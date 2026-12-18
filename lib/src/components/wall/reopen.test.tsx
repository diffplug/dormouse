import { setWorkspaceTransferPending } from '../../lib/window-session-aggregator';
/**
 * @vitest-environment jsdom
 *
 * Reopen (`docs/specs/reopen.md`): a reopenable close leaves a record, and the
 * verb — command-mode `u` or `dor reopen` — rebuilds it as a new Surface.
 */
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SURFACE_CONTROL_METHODS, WINDOW_CONTROL_METHODS } from 'dor/protocol';
import { Wall } from '../Wall';
import { setPlatform } from '../../lib/platform';
import { FakePtyAdapter } from '../../lib/platform/fake-adapter';
import { _reopenRecordsForTesting, _resetReopenStackForTesting, popReopenRecord, pushReopenRecord, type SurfaceReopenRecord } from '../../lib/reopen-stack';
import { DEFAULT_WORKSPACE_ID } from '../../lib/session-types';
import * as terminalRegistry from '../../lib/terminal-registry';
import { recordToolAnnounce, resetToolAnnounces } from '../../lib/tool-announce-store';
import { recordToolDirty, resetToolDirty } from '../../lib/tool-dirty-store';
import { mountWallHarness, registerStubScreen, stubBrowserTabs, type WallHarness } from './wall-test-utils';
import { closeTab, type BrowserTabs } from './browser-tabs';
import { getWallHandle } from './wall-handles';
import { reopenClosed } from './reopen';
import { installSurfaceIdPool, resetSurfaceIdPool } from '../../lib/surface-ids';
import { getWorkspaceBootPlan } from './workspace-boot-plans';
import { _resetPendingKillsForTesting, addPendingKill, getPendingKills } from '../../lib/pending-kills';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../TerminalPane', () => ({
  TerminalPane: ({ id }: { id: string }) => <div data-testid="terminal-pane" data-session-id={id} />,
}));

let harness: WallHarness;

beforeEach(() => {
  resetSurfaceIdPool();
  setPlatform(new FakePtyAdapter());
  harness = mountWallHarness();
  _resetReopenStackForTesting();
});

afterEach(() => {
  harness.dispose();
  vi.restoreAllMocks();
  _resetReopenStackForTesting();
});

const WEB_PARAMS = { surfaceType: 'browser', renderMode: 'iframe', url: 'http://localhost:5173/docs' };

/** A terminal beside an iframe browser, in command mode. */
async function renderTerminalBesideBrowser(): Promise<void> {
  await act(async () => harness.root.render(<Wall
    restoredLathLayout={{
      version: 1,
      tree: { root: { kind: 'split', dir: 'row', children: [
        { node: { kind: 'leaf', id: 'surface:a' }, weight: 0.5 },
        { node: { kind: 'leaf', id: 'surface:web' }, weight: 0.5 },
      ] } },
      leafMeta: {
        'surface:a': { component: 'terminal', tabComponent: 'terminal', title: 'shell' },
        'surface:web': { component: 'browser', tabComponent: 'surface', title: 'docs', params: WEB_PARAMS },
      },
    }}
    initialMode="command"
  />));
  await harness.flush();
}

function control<T>(method: string, params: Record<string, unknown> = {}): Promise<{ ok: boolean; error?: string; result?: T }> {
  return new Promise((resolve) => {
    act(() => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: { method, params, respond: resolve } }));
    });
  });
}

/** The newest record, which the test expects to be a Surface's. */
function newestSurfaceRecord(): SurfaceReopenRecord {
  const record = _reopenRecordsForTesting()[0];
  if (record?.kind !== 'surface') throw new Error(`expected a Surface record, got ${record?.kind ?? 'none'}`);
  return record;
}

const leafIds = (): string[] => Array.from(harness.container.querySelectorAll<HTMLElement>('[data-lath-leaf]')).map(el => el.dataset.lathLeaf!);

async function pressU(): Promise<void> {
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', bubbles: true, cancelable: true })); });
  await harness.flush();
}

describe('Reopen a closed browser tab', () => {
  let dispose = () => {};
  afterEach(() => dispose());
  /** Stand in for the browser Surface's renderer: two tabs it can add to. */
  function tabbedWeb<T extends BrowserTabs>(tabs: T): T {
    dispose();
    dispose = registerStubScreen('surface:web', { tabs }).dispose;
    return tabs;
  }

  it('reopens the newest as a new tab in its Surface, bringing that pane into view, by u and by dor reopen', async () => {
    await renderTerminalBesideBrowser();
    const tabs = tabbedWeb(stubBrowserTabs(2));
    closeTab('surface:web', 't2');
    closeTab('surface:web', 't1');
    const focus = vi.spyOn(getWallHandle(DEFAULT_WORKSPACE_ID)!, 'focusSurface');
    await pressU();
    expect(tabs.open).toHaveBeenCalledExactlyOnceWith('https://1.example/');
    expect(focus).toHaveBeenCalledExactlyOnceWith('surface:web', true);
    const answer = await control(WINDOW_CONTROL_METHODS.reopen);
    expect(answer).toEqual({ ok: true, result: { status: 'reopened', kind: 'tab', surfaceId: 'surface:web' } });
    expect(tabs.open).toHaveBeenLastCalledWith('https://2.example/');
    expect(focus).toHaveBeenCalledOnce();
    expect(leafIds()).toEqual(['surface:a', 'surface:web']);
  });

  it('drops a tab closed before its Surface, which comes back with the tabs it had', async () => {
    await renderTerminalBesideBrowser();
    const tabs = tabbedWeb(stubBrowserTabs(2));
    closeTab('surface:web', 't2');
    await control(SURFACE_CONTROL_METHODS.kill, { surface: 'surface:web', confirmation: { mode: 'dangerously' } });
    await harness.flush();
    await pressU();
    expect(leafIds().sort()).toEqual(['surface:1', 'surface:a']);
    expect(await control(WINDOW_CONTROL_METHODS.reopen)).toEqual({ ok: false, error: 'Nothing to reopen' });
    expect(tabs.open).not.toHaveBeenCalled();
  });

  it('drops a tab whose Surface no longer opens tabs, reopening the close behind it', async () => {
    await renderTerminalBesideBrowser();
    // Another tabbed member's close, behind it.
    const other = stubBrowserTabs(2);
    const otherScreen = registerStubScreen('surface:a', { tabs: other });
    try {
      closeTab('surface:a', 't2');
      tabbedWeb(stubBrowserTabs(2));
      closeTab('surface:web', 't2');
      // Swapped to a single-page renderer.
      tabbedWeb({ ...stubBrowserTabs(2), open: undefined });
      const answer = await control(WINDOW_CONTROL_METHODS.reopen);
      expect(answer).toEqual({ ok: true, result: { status: 'reopened', kind: 'tab', surfaceId: 'surface:a' } });
      expect(other.open).toHaveBeenCalledExactlyOnceWith('https://2.example/');
      expect(_reopenRecordsForTesting()).toEqual([]);
    } finally {
      otherScreen.dispose();
    }
  });
  it('keeps a tab whose Surface is a pending kill, reopening it after the Surface comes back', async () => {
    await renderTerminalBesideBrowser();
    const tabs = tabbedWeb(stubBrowserTabs(2));
    closeTab('surface:web', 't2');
    // The browser goes pending: out of the layout, its renderer parked.
    dispose();
    const restore = vi.fn(() => { tabbedWeb(tabs); });
    addPendingKill({ kind: 'surface', id: 'surface:web', workspaceId: DEFAULT_WORKSPACE_ID, title: 'docs', label: 'Browser' }, { restore, finalize: () => {} });
    try {
      expect((await control(WINDOW_CONTROL_METHODS.reopen)).result).toEqual({ status: 'reopened', kind: 'surface', surfaceId: 'surface:web' });
      expect(restore).toHaveBeenCalledOnce();
      expect((await control(WINDOW_CONTROL_METHODS.reopen)).result).toEqual({ status: 'reopened', kind: 'tab', surfaceId: 'surface:web' });
      expect(tabs.open).toHaveBeenCalledExactlyOnceWith('https://2.example/');
    } finally {
      _resetPendingKillsForTesting();
    }
  });

  it('passes a tab gone with its Surface to a window that closed before it, but after the next record', async () => {
    const fake = new FakePtyAdapter();
    const reopenClosedWindow = vi.fn(async (newerThan: number) => newerThan < 1000);
    Object.assign(fake, { reopenClosedWindow });
    setPlatform(fake);
    await renderTerminalBesideBrowser();
    pushReopenRecord({ kind: 'tab', closedAt: 2000, surfaceId: 'surface:gone', url: 'https://gone.example/' });
    expect(await control(WINDOW_CONTROL_METHODS.reopen)).toEqual({ ok: true, result: { status: 'reopened', kind: 'window' } });
    expect(reopenClosedWindow.mock.calls).toEqual([[0]]);
    expect(_reopenRecordsForTesting()).toEqual([]);
  });
});

describe('the reopen stack', () => {
  const record = (n: number): SurfaceReopenRecord => ({
    kind: 'surface', closedAt: n, workspaceId: DEFAULT_WORKSPACE_ID,
    pane: { id: `p${n}`, cwd: null, title: '', untouched: true },
    meta: { component: 'terminal', tabComponent: 'terminal', title: '' },
    placement: { kind: 'door', index: 0, token: null },
  });

  it('pops newest first and keeps only the newest 20', () => {
    for (let n = 1; n <= 25; n++) pushReopenRecord(record(n));
    expect(_reopenRecordsForTesting()).toHaveLength(20);
    expect(popReopenRecord()?.closedAt).toBe(25);
    expect(popReopenRecord()?.closedAt).toBe(24);
    expect(_reopenRecordsForTesting().at(-1)?.closedAt).toBe(6);
  });
});

describe('Reopen', () => {
  it('rebuilds a reopenable close where it sat, as a new Surface with a new id', async () => {
    await renderTerminalBesideBrowser();
    const killed = await control<{ surfaceId: string }>(SURFACE_CONTROL_METHODS.kill, { surface: 'surface:web', confirmation: { mode: 'dangerously' } });
    expect(killed.ok).toBe(true);
    await harness.flush();
    expect(leafIds()).toEqual(['surface:a']);
    expect(_reopenRecordsForTesting()).toHaveLength(1);

    await pressU();
    const reopened = leafIds().find(id => id !== 'surface:a')!;
    expect(reopened).toBe('surface:1');
    // Back on the right of pane-a, as it sat.
    const layout = getWallHandle(DEFAULT_WORKSPACE_ID)!.serializeNow().lathLayout as { tree: { root: unknown }; leafMeta: Record<string, { params?: unknown }> };
    expect(layout.tree.root).toMatchObject({ kind: 'split', dir: 'row', children: [{ node: { id: 'surface:a' } }, { node: { id: reopened } }] });
    expect(layout.leafMeta[reopened].params).toMatchObject(WEB_PARAMS);
    const listed = await control<{ surfaces: Array<{ id: string; url?: string }> }>(SURFACE_CONTROL_METHODS.list);
    expect(listed.result!.surfaces.map(s => s.id)).toContain('surface:1');
    expect(_reopenRecordsForTesting()).toHaveLength(0);
  });

  it('records nothing for a close that is not reopenable', async () => {
    // pane-a has no Session yet, so it reads as touched and confirms.
    await renderTerminalBesideBrowser();
    await control(SURFACE_CONTROL_METHODS.kill, { surface: 'surface:a', confirmation: { mode: 'dangerously' } });
    await harness.flush();
    expect(leafIds()).toEqual(['surface:web']);
    expect(_reopenRecordsForTesting()).toHaveLength(0);
  });

  it('closes a clean viewer that declared itself safe to stop at once, and reopens it running the same command', async () => {
    const params = { surfaceType: 'tool', command: 'dor __view-file /repo/README.md', toolArgv: ['dor', '__view-file', '/repo/README.md'], cwd: '/repo', toolScope: 'builtin', toolName: 'file', toolRender: 'iframe', toolPort: 'announced' };
    const restore = vi.spyOn(terminalRegistry, 'restoreTerminal').mockImplementation(() => ({}) as ReturnType<typeof terminalRegistry.restoreTerminal>);
    await act(async () => harness.root.render(<Wall
      restoredLathLayout={{
        version: 1,
        tree: { root: { kind: 'split', dir: 'row', children: [
          { node: { kind: 'leaf', id: 'surface:a' }, weight: 0.5 },
          { node: { kind: 'leaf', id: 'surface:viewer' }, weight: 0.5 },
        ] } },
        leafMeta: {
          'surface:a': { component: 'terminal', tabComponent: 'terminal', title: 'shell' },
          'surface:viewer': { component: 'tool', tabComponent: 'tool', title: 'README.md', params },
        },
      }}
      initialMode="command"
    />));
    await harness.flush();
    act(() => {
      terminalRegistry.applyTerminalSemanticEvents('surface:viewer', [{ type: 'commandLine', commandLine: params.command }, { type: 'commandStart' }]);
      recordToolDirty('surface:viewer', false);
      recordToolAnnounce('surface:viewer', { port: null, name: null, dehydrate: true });
    });
    try {
      await act(async () => {
        harness.container.querySelector<HTMLButtonElement>('[data-lath-leaf="surface:viewer"] button[aria-label="Kill"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      await harness.flush();
      expect(document.body.textContent).not.toContain('Confirm kill');
      expect(leafIds()).toEqual(['surface:a']);
      await pressU();
      const reopened = leafIds().find(id => id !== 'surface:a')!;
      expect(restore).toHaveBeenCalledWith(reopened, expect.objectContaining({ command: params.command }));
    } finally {
      terminalRegistry.removeTerminalPaneState('surface:viewer');
      resetToolDirty();
      resetToolAnnounces();
    }
  });

  it('answers dor reopen with the reopened ref, and refuses an empty stack', async () => {
    await renderTerminalBesideBrowser();
    expect(await control(WINDOW_CONTROL_METHODS.reopen)).toEqual({ ok: false, error: 'Nothing to reopen' });
    await control(SURFACE_CONTROL_METHODS.kill, { surface: 'surface:web', confirmation: { mode: 'dangerously' } });
    await harness.flush();
    const reopened = await control<{ kind: string; surfaceId: string }>(WINDOW_CONTROL_METHODS.reopen);
    expect(reopened.result).toMatchObject({ status: 'reopened', kind: 'surface', surfaceId: 'surface:1' });
    await harness.flush();
    expect(leafIds()).toHaveLength(2);
  });

  it('reopens a Workspace larger than the Surface id pool under numbered ids alone', async () => {
    vi.spyOn(terminalRegistry, 'restoreTerminal').mockImplementation(() => ({}) as ReturnType<typeof terminalRegistry.restoreTerminal>);
    let next = 100;
    await installSurfaceIdPool(async (count) => Array.from({ length: Math.min(count, 64) }, () => `surface:${++next}`), 0);
    pushReopenRecord({ kind: 'workspace', closedAt: 1, index: 0, workspace: {
      id: 'workspace:9', name: 'big', nameIsAuto: false,
      session: { version: 4, panes: Array.from({ length: 20 }, (_, i) => ({ id: `old-${i}`, cwd: null, title: '', untouched: true })) },
    } });
    const reopened = await reopenClosed({ gesture: false });
    const { initialPaneIds } = getWorkspaceBootPlan((reopened as { workspaceId: string }).workspaceId);
    expect(initialPaneIds).toHaveLength(20);
    expect(initialPaneIds!.every(id => /^surface:\d+$/.test(id))).toBe(true);
  });

  it('reopens a closed window the host holds when it closed after this Window\'s newest record', async () => {
    const fake = new FakePtyAdapter();
    const reopenClosedWindow = vi.fn(async (newerThan: number) => newerThan < 1000);
    Object.assign(fake, { reopenClosedWindow });
    setPlatform(fake);
    await renderTerminalBesideBrowser();
    await control(SURFACE_CONTROL_METHODS.kill, { surface: 'surface:web', confirmation: { mode: 'dangerously' } });
    await harness.flush();
    const [record] = _reopenRecordsForTesting();
    // The window closed later than the Surface did: it comes back first.
    record.closedAt = 500;
    expect((await control(WINDOW_CONTROL_METHODS.reopen)).result).toEqual({ status: 'reopened', kind: 'window' });
    expect(reopenClosedWindow).toHaveBeenLastCalledWith(500);
    expect(_reopenRecordsForTesting()).toHaveLength(1);
    // The Surface closed later than any window: this Window's own record wins.
    record.closedAt = 2000;
    expect((await control(WINDOW_CONTROL_METHODS.reopen)).result).toMatchObject({ kind: 'surface' });
    expect(reopenClosedWindow).toHaveBeenLastCalledWith(2000);
  });

  it('records a close once, however many kills reach it during its fade', async () => {
    await renderTerminalBesideBrowser();
    // The second lands after the first has started the fade, before it removes the pane.
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      for (let i = 0; i < 2; i++) {
        await act(async () => {
          window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
            method: SURFACE_CONTROL_METHODS.kill, params: { surface: 'surface:web', confirmation: { mode: 'dangerously' } }, respond: () => {},
          } }));
          for (let tick = 0; tick < 10; tick++) await Promise.resolve();
        });
      }
      vi.runAllTimers();
    } finally {
      vi.useRealTimers();
    }
    await harness.flush();
    expect(_reopenRecordsForTesting()).toHaveLength(1);
  });

  it('reopens a closed preview viewer pinned, leaving the slot to a newer preview', async () => {
    const params = { surfaceType: 'tool', command: 'dor __view-file /repo/a.md', cwd: '/repo', toolScope: 'builtin', toolName: 'file', toolPreview: true };
    vi.spyOn(terminalRegistry, 'restoreTerminal').mockImplementation(() => ({}) as ReturnType<typeof terminalRegistry.restoreTerminal>);
    await act(async () => harness.root.render(<Wall
      restoredLathLayout={{ version: 1, tree: { root: { kind: 'split', dir: 'row', children: [
        { node: { kind: 'leaf', id: 'surface:a' }, weight: 0.5 }, { node: { kind: 'leaf', id: 'surface:slot' }, weight: 0.5 },
      ] } }, leafMeta: {
        'surface:a': { component: 'terminal', tabComponent: 'terminal', title: 'shell' },
        'surface:slot': { component: 'tool', tabComponent: 'tool', title: 'a.md', params },
      } }}
      initialMode="command"
    />));
    await harness.flush();
    act(() => {
      terminalRegistry.applyTerminalSemanticEvents('surface:slot', [{ type: 'commandLine', commandLine: params.command }, { type: 'commandStart' }]);
      recordToolDirty('surface:slot', false);
      recordToolAnnounce('surface:slot', { port: null, name: null, dehydrate: true });
    });
    try {
      await control(SURFACE_CONTROL_METHODS.kill, { surface: 'surface:slot', confirmation: { mode: 'dangerously' } });
      await harness.flush();
      expect(newestSurfaceRecord().meta.params).not.toHaveProperty('toolPreview');
    } finally {
      terminalRegistry.removeTerminalPaneState('surface:slot');
      resetToolDirty();
      resetToolAnnounces();
    }
  });

  it('falls back to this Window\'s own records when the host cannot answer for closed windows', async () => {
    const fake = new FakePtyAdapter();
    Object.assign(fake, { reopenClosedWindow: vi.fn(async () => { throw new Error('sessions dir unavailable'); }) });
    setPlatform(fake);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await renderTerminalBesideBrowser();
    await control(SURFACE_CONTROL_METHODS.kill, { surface: 'surface:web', confirmation: { mode: 'dangerously' } });
    await harness.flush();
    expect((await control(WINDOW_CONTROL_METHODS.reopen)).result).toMatchObject({ kind: 'surface' });
  });

  it('refuses dor reopen as still mounting, keeping the record, when no Wall can take it', async () => {
    pushReopenRecord({
      kind: 'surface', closedAt: 1, workspaceId: DEFAULT_WORKSPACE_ID,
      pane: { id: 'p', cwd: null, title: '', untouched: true },
      meta: { component: 'terminal', tabComponent: 'terminal', title: '' },
      placement: { kind: 'door', index: 0, token: null },
    });
    await expect(reopenClosed({ gesture: false })).rejects.toThrow('is still mounting');
    expect(_reopenRecordsForTesting()).toHaveLength(1);
  });

  it('answers a restored pending aux terminal with the parent it went back on', async () => {
    await renderTerminalBesideBrowser();
    addPendingKill({ kind: 'aux', id: 'aux-x', workspaceId: DEFAULT_WORKSPACE_ID, surfaceId: 'surface:a', title: 'shell', label: 'Aux terminal' }, { restore: () => {}, finalize: () => {} });
    try {
      expect((await control(WINDOW_CONTROL_METHODS.reopen)).result).toEqual({ status: 'reopened', kind: 'surface', surfaceId: 'surface:a' });
    } finally {
      _resetPendingKillsForTesting();
    }
  });

  it('passes over a pending kill that cannot come back now, to the next one, then the record behind it', async () => {
    await renderTerminalBesideBrowser();
    await control(SURFACE_CONTROL_METHODS.kill, { surface: 'surface:web', confirmation: { mode: 'dangerously' } });
    await harness.flush();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
    const older = vi.fn(() => true);
    addPendingKill({ kind: 'aux', id: 'aux-old', workspaceId: DEFAULT_WORKSPACE_ID, surfaceId: 'surface:a', title: 'shell', label: 'Aux terminal' }, { restore: older, finalize: () => {} });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
    addPendingKill({ kind: 'aux', id: 'aux-x', workspaceId: DEFAULT_WORKSPACE_ID, surfaceId: 'surface:a', title: 'shell', label: 'Aux terminal' }, { restore: () => false, finalize: () => {} });
    try {
      expect((await control(WINDOW_CONTROL_METHODS.reopen)).result).toMatchObject({ kind: 'surface', surfaceId: 'surface:a' });
      expect(older).toHaveBeenCalledOnce();
      expect((await control(WINDOW_CONTROL_METHODS.reopen)).result).toMatchObject({ kind: 'surface' });
      expect(await control(WINDOW_CONTROL_METHODS.reopen)).toEqual({ ok: false, error: 'Nothing to reopen' });
      expect(getPendingKills().map(kill => kill.id)).toEqual(['aux-x']);
    } finally {
      _resetPendingKillsForTesting();
    }
  });

  it.each([false, true])('rechecks closed windows after a pending aux terminal refuses (older local record: %s)', async (withRecord) => {
    await renderTerminalBesideBrowser();
    if (withRecord) {
      await control(SURFACE_CONTROL_METHODS.kill, { surface: 'surface:web', confirmation: { mode: 'dangerously' } });
      await harness.flush();
      _reopenRecordsForTesting()[0].closedAt = 500;
    }
    const fake = new FakePtyAdapter();
    const reopenClosedWindow = vi.fn(async (newerThan: number) => newerThan < 1000);
    Object.assign(fake, { reopenClosedWindow });
    setPlatform(fake);
    const restore = vi.fn(() => false);
    addPendingKill({ kind: 'aux', id: 'blocked-aux', workspaceId: DEFAULT_WORKSPACE_ID, surfaceId: 'surface:a', title: 'shell', label: 'Aux terminal' }, { restore, finalize: () => {} });
    try {
      expect((await control(WINDOW_CONTROL_METHODS.reopen)).result).toEqual({ status: 'reopened', kind: 'window' });
      expect(restore).toHaveBeenCalledOnce();
      expect(reopenClosedWindow).toHaveBeenLastCalledWith(withRecord ? 500 : 0);
      expect(_reopenRecordsForTesting()).toHaveLength(withRecord ? 1 : 0);
      expect(getPendingKills().map(kill => kill.id)).toEqual(['blocked-aux']);
    } finally {
      _resetPendingKillsForTesting();
    }
  });

  it('runs overlapping reopens one after another, each choosing after the last one\'s host answer', async () => {
    await renderTerminalBesideBrowser();
    const fake = new FakePtyAdapter();
    let answerFirst!: (reopened: boolean) => void;
    const reopenClosedWindow = vi.fn()
      .mockImplementationOnce(() => new Promise<boolean>(resolve => { answerFirst = resolve; }))
      .mockResolvedValue(false);
    Object.assign(fake, { reopenClosedWindow });
    setPlatform(fake);
    const restore = vi.fn(() => true);
    addPendingKill({ kind: 'aux', id: 'aux-x', workspaceId: DEFAULT_WORKSPACE_ID, surfaceId: 'surface:a', title: 'shell', label: 'Aux terminal' }, { restore, finalize: () => {} });
    // A tab closed after the pending kill began, in another Surface.
    const screen = registerStubScreen('surface:web', { tabs: stubBrowserTabs(2) });
    pushReopenRecord({ kind: 'tab', closedAt: Date.now() + 1000, surfaceId: 'surface:web', url: 'https://2.example/' });
    try {
      const first = reopenClosed({ gesture: false });
      const second = reopenClosed({ gesture: false });
      await vi.waitFor(() => expect(reopenClosedWindow).toHaveBeenCalled());
      await act(async () => { answerFirst(false); });
      expect(await first).toEqual({ status: 'reopened', kind: 'tab', surfaceId: 'surface:web' });
      expect(await second).toEqual({ status: 'reopened', kind: 'surface', surfaceId: 'surface:a' });
      expect(restore).toHaveBeenCalledOnce();
    } finally {
      screen.dispose();
      _resetPendingKillsForTesting();
    }
  });

  it('says so briefly when `u` finds nothing to reopen', async () => {
    await renderTerminalBesideBrowser();
    await pressU();
    expect(document.body.textContent).toContain('Nothing to reopen');
    expect(leafIds()).toEqual(['surface:a', 'surface:web']);
  });

  it('closes a reopenable Door from the kill key as a Door, so it reopens as one', async () => {
    await renderTerminalBesideBrowser();
    // Minimizing leaves the Door selected in command mode.
    await act(async () => { harness.container.querySelector<HTMLElement>('[data-lath-leaf="surface:web"] [aria-label="Minimize"]')!.click(); });
    await harness.flush();
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true })); });
    await harness.flushFrame();
    await harness.flush();
    expect(harness.container.querySelector('[data-door-id]')).toBeNull();
    expect(leafIds()).toEqual(['surface:a']);
    expect(newestSurfaceRecord().placement.kind).toBe('door');
  });

  it('puts a reopened Door back at its slot on the Baseboard', async () => {
    await renderTerminalBesideBrowser();
    await act(async () => { harness.container.querySelector<HTMLElement>('[data-lath-leaf="surface:web"] [aria-label="Minimize"]')!.click(); });
    await harness.flush();
    await control(SURFACE_CONTROL_METHODS.kill, { surface: 'surface:web', confirmation: { mode: 'dangerously' } });
    await harness.flush();
    expect(harness.container.querySelector('[data-door-id]')).toBeNull();
    await pressU();
    const door = harness.container.querySelector<HTMLElement>('[data-door-id]');
    expect(door?.dataset.doorId).toBeDefined();
    expect(door?.dataset.doorId).not.toBe('surface:web');
    expect(leafIds()).toEqual(['surface:a']);
  });
});

it.each([false, true])('keeps a tab reopen record while its Surface\'s Workspace is transferring (gesture: %s)', async (gesture) => {
  await renderTerminalBesideBrowser();
  const tabs = stubBrowserTabs(2);
  const screen = registerStubScreen('surface:web', { tabs });
  closeTab('surface:web', 't2');
  const records = [..._reopenRecordsForTesting()];
  setWorkspaceTransferPending(DEFAULT_WORKSPACE_ID, true);
  try {
    await act(async () => {
      if (gesture) expect(await reopenClosed({ gesture })).toBeNull();
      else await expect(reopenClosed({ gesture })).rejects.toThrow('Workspace is transferring');
    });
    expect(_reopenRecordsForTesting()).toEqual(records);
    expect(tabs.open).not.toHaveBeenCalled();
  } finally {
    setWorkspaceTransferPending(DEFAULT_WORKSPACE_ID, false);
    screen.dispose();
  }
});

it.each([false, true])('keeps a Surface reopen record while its destination Workspace is transferring (gesture: %s)', async (gesture) => {
  await renderTerminalBesideBrowser();
  await act(async () => {
    getWallHandle(DEFAULT_WORKSPACE_ID)!.handleDorControl({ requestId: 'kill', method: SURFACE_CONTROL_METHODS.kill,
      params: { surface: 'surface:web', confirmation: { mode: 'dangerously' } }, respond: vi.fn() });
  });
  await harness.flush();
  const records = _reopenRecordsForTesting();
  expect(records).toHaveLength(1);
  setWorkspaceTransferPending(DEFAULT_WORKSPACE_ID, true);
  try {
    await act(async () => {
      if (gesture) expect(await reopenClosed({ gesture })).toBeNull();
      else await expect(reopenClosed({ gesture })).rejects.toThrow('Workspace is transferring');
    });
    expect(_reopenRecordsForTesting()).toEqual(records);
    expect(getWallHandle(DEFAULT_WORKSPACE_ID)!.surfaceIds()).toEqual(['surface:a']);
  } finally { setWorkspaceTransferPending(DEFAULT_WORKSPACE_ID, false); }
});
