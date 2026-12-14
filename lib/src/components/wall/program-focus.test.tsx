/**
 * @vitest-environment jsdom
 *
 * Who holds the keyboard when a program asks for focus while the user has a
 * terminal context open (docs/specs/dor-cli.md -> Focus intent). A file of its
 * own: Tool launches share one queue, which another suite can leave waiting.
 */
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SURFACE_CONTROL_METHODS } from 'dor/protocol';
import { setPlatform } from '../../lib/platform';
import { dispatchDorControlRequest } from '../../lib/platform/dor-control-dispatch';
import { FakePtyAdapter } from '../../lib/platform/fake-adapter';
import { resetSurfaceIdPool } from '../../lib/surface-ids';
import * as terminalRegistry from '../../lib/terminal-registry';
import { Wall } from '../Wall';
import { disposeAllAgentBrowserSurfaceControllers } from './agent-browser-surface-controller';
import { installBrowserHost, installPaneWebview, mountWallHarness, reportRunning, type WallHarness } from './wall-test-utils';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../TerminalPane', async () => ({ TerminalPane: (await import('./wall-test-utils')).StubTerminalPane }));

describe("a program's focus and an open terminal context", () => {
  const TOOL = 'surface:tool';
  let harness: WallHarness;
  let container: HTMLDivElement;
  let fake: FakePtyAdapter;
  const context = () => container.querySelector<HTMLElement>('[data-terminal-context]:not([inert])');
  type Origin = { surfaceId?: string; auxParentId?: string };
  async function ask(method: string, params: Record<string, unknown>, origin: Origin = { surfaceId: 'surface:b' }, options?: { oscOpen: boolean; oscTrusted: boolean }) {
    const respond = vi.fn();
    await act(async () => dispatchDorControlRequest({ requestId: `focus-${method}`, method, params, ...origin }, respond, options));
    await harness.flush();
    await harness.flushFrame();
    return respond.mock.calls[0]?.[0] as { ok: boolean; error?: string; result: { surfaceId: string } };
  }
  const selected = async () => ((await ask(SURFACE_CONTROL_METHODS.list, {})).result as unknown as { surfaces: { id: string; focused: boolean }[] })
    .surfaces.filter((row) => row.focused).map((row) => row.id);
  let focus: ReturnType<typeof vi.spyOn>;
  const focusedSurfaces = () => focus.mock.calls.filter(([, focused]: unknown[]) => focused).map(([id]: unknown[]) => id);

  beforeEach(async () => {
    resetSurfaceIdPool();
    fake = new FakePtyAdapter();
    setPlatform(fake);
    harness = mountWallHarness();
    ({ container } = harness);
    Object.assign(fake, { toolControl: vi.fn(async () => ({
      status: 'ok', projectRoot: '/repo', path: '/repo/dormouse.yml', name: 'storybook', run: 'pnpm storybook',
      render: 'iframe', port: 'announced', key: ['/repo'], warnings: [],
    })) });
    for (const [id, command] of [['surface:b', 'pnpm dev'], ['surface:door', 'pnpm doored'], [TOOL, 'pnpm storybook']]) {
      terminalRegistry.seedTerminalManualCwd(id, '/repo');
      reportRunning(id, command);
    }
    const browser = { component: 'browser', tabComponent: 'surface' };
    await act(async () => harness.root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="passthrough" initialDoors={[
      { id: 'surface:door', title: 'door' },
      { id: 'surface:web', title: 'web', ...browser, params: { surfaceType: 'browser', renderMode: 'webview', url: 'https://example.com/' } },
      { id: 'surface:auto', title: 'auto', ...browser, params: { surfaceType: 'browser', renderMode: 'agent-browser-screencast', key: 'k', session: 'k', url: 'https://example.com/' } },
      { id: TOOL, title: 'storybook', component: 'tool', tabComponent: 'tool',
        params: { surfaceType: 'tool', command: 'pnpm storybook', cwd: '/repo', toolName: 'storybook', toolKey: ['storybook', '/repo'], toolRender: 'iframe', toolPort: 'announced' } },
    ]} />));
    await harness.flush();
  });
  afterEach(() => {
    harness.dispose();
    vi.restoreAllMocks();
    disposeAllAgentBrowserSurfaceControllers();
    for (const id of ['surface:b', 'surface:door', TOOL]) terminalRegistry.removeTerminalPaneState(id);
  });

  async function openContext() {
    const header = container.querySelector('[data-pane-header-for="surface:a"]')!;
    act(() => { header.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true, cancelable: true })); });
    act(() => { header.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
    await harness.flush();
    await harness.flushFrame();
    expect(context()!.contains(document.activeElement)).toBe(true);
    focus = vi.spyOn(terminalRegistry, 'focusSession');
  }

  const ENSURE = { cwd: '/repo', minimized: false };
  const PAGE = { url: 'https://example.com/' };
  const COMMANDS: [string, string, Record<string, unknown>, string | null][] = [
    ['ensure reusing a pane', 'surface.ensure', { ...ENSURE, command: ['pnpm', 'dev'] }, 'surface:b'],
    ['ensure reusing a Door', 'surface.ensure', { ...ENSURE, command: ['pnpm', 'doored'] }, 'surface:door'],
    ['tool reusing a Tool', 'surface.tool', { name: 'storybook', cwd: '/repo' }, TOOL],
    ['webview reusing a pane', 'surface.webview', PAGE, 'surface:web'],
    ['agent-browser reusing a pane', 'surface.browser', { provider: 'agent-browser', key: 'k', session: 'k' }, 'surface:auto'],
    ['split', 'surface.split', { direction: 'right' }, null],
    ['webview opening a pane', 'surface.webview', { ...PAGE, fresh: true }, null],
    ['agent-browser opening a pane', 'surface.browser', { provider: 'agent-browser', key: 'new', session: 'new' }, null],
  ];
  const prepare = (method: string) => {
    if (method === 'surface.browser') installBrowserHost();
    if (method === 'surface.webview') installPaneWebview(fake);
  };

  it.each(COMMANDS)('%s --focus shows its Surface but leaves an open context the keyboard', async (_, method, params, target) => {
    prepare(method);
    await openContext();
    const answer = await ask(method, { ...params, focus: true });
    expect(answer.ok).toBe(true);
    const id = target ?? answer.result.surfaceId;
    expect(container.querySelector(`[data-lath-leaf="${id}"]`)).not.toBeNull();
    expect(context()!.contains(document.activeElement)).toBe(true);
    expect(focusedSurfaces()).toEqual([]);
    expect(container.querySelector(`[data-session-id="${id}"][data-focused="true"]`)).toBeNull();
    expect(await selected()).toEqual(['surface:a']);
  });

  it.each(COMMANDS)('%s --focus takes the keyboard with no context open', async (_, method, params, target) => {
    prepare(method);
    const answer = await ask(method, { ...params, focus: true });
    expect(answer.ok).toBe(true);
    expect(await selected()).toEqual([target ?? answer.result.surfaceId]);
  });

  it('a Tool opening what is already open shows it but leaves an open context the keyboard', async () => {
    await openContext();
    const answer = await ask('surface.tool', { file: '/repo/a.md', cwd: '/repo' }, { surfaceId: TOOL }, { oscOpen: true, oscTrusted: true });
    expect(answer).toMatchObject({ ok: true, result: { status: 'existing', surfaceId: TOOL } });
    expect(container.querySelector(`[data-lath-leaf="${TOOL}"]`)).not.toBeNull();
    expect(focusedSurfaces()).toEqual([]);
    expect(await selected()).toEqual(['surface:a']);
  });

  it("takes the keyboard for a click's reveal, and for a command typed in the context's own terminal", async () => {
    installPaneWebview(fake);
    await openContext();
    await ask('surface.webview', PAGE);
    expect(await selected()).toEqual(['surface:web']);
    await ask('surface.set', { surfaces: ['surface:door'], focus: true }, { surfaceId: 'surface:aux-a', auxParentId: 'surface:a' });
    expect(focusedSurfaces()).toEqual(['surface:web', 'surface:door']);
  });

  it.each(['paned', 'zoomed'])('refuses `dor set --focus` (%s), applying nothing, under an open context', async (view) => {
    await openContext();
    const set = () => ask('surface.set', { surfaces: ['surface:door'], view, focus: true });
    expect(await set()).toEqual({ ok: false, error: '--focus cannot take the keyboard from an open terminal context' });
    expect(container.querySelector('[data-lath-leaf="surface:door"]')).toBeNull();
    expect(focusedSurfaces()).toEqual([]);
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Close terminal context"]')!.click());
    expect((await set()).ok).toBe(true);
    expect(await selected()).toEqual(['surface:door']);
  });
});
