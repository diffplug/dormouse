import { previousWorkspaceSession, SESSION_SAVE_DEBOUNCE_MS, setWorkspaceTransferPending } from '../lib/window-session-aggregator';
import type { NextMemberKind } from '../lib/workspace-union';
/**
 * @vitest-environment jsdom
 *
 * Integration smoke for the Wall on the Lath engine: it renders panes through
 * LathHost, splits/kills through the engine, and persists the Lath layout on save.
 * jsdom has no real layout, so this asserts structure (leaf count, save shape), not
 * geometry, which the play tests in `lib/src/stories/Wall.stories.tsx` check in a
 * real browser.
 */
import { act, type ReactElement } from 'react';
import { type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatchDorControlRequest } from '../lib/platform/dor-control-dispatch';
import { SURFACE_CONTROL_METHODS } from 'dor/protocol';
import { sessionForKey } from 'dor-lib-common/browser-providers';
import { _resetRunHoldsForTesting, holdForHostInterrupt, releaseRunHold } from '../lib/tool-run-hold';
import { Wall } from './Wall';
import * as auxTerminals from '../lib/aux-terminal';
import * as pendingKills from '../lib/pending-kills';
import { answerClientClose } from '../remote/burrow/client-close';
import * as browserSurface from './wall/browser-surface';
import * as lathWallEngine from './wall/lath-wall-engine';
import { TERMINAL_CLOSE_REFUSAL } from './wall/close-for-client';
import * as agentBrowserScreen from './wall/agent-browser-screen';
import { getAgentBrowserScreenController, type RenderMode } from './wall/agent-browser-screen';
import { disposeAllAgentBrowserSurfaceControllers, getAgentBrowserSurfaceController } from './wall/agent-browser-surface-controller';
import * as browserAutomation from './wall/browser-automation';
import { setDevServerResolution } from './wall/agent-browser-ports';
import { IS_MAC, setPlatform } from '../lib/platform';
import { FakePtyAdapter } from '../lib/platform/fake-adapter';
import type { PlatformAdapter, ToolControlResult, ToolHostRequest } from '../lib/platform/types';
import type { BrowserRequest, BrowserResult } from '../lib/platform/browser-automation';
import type { PersistedSession } from '../lib/session-types';
import * as terminalRegistry from '../lib/terminal-registry';
import { UNNAMED_PANEL_TITLE } from '../lib/terminal-registry';
import { markSessionTouched, pendingShellOpts, registry, type TerminalEntry } from '../lib/terminal-store';
import { createTerminalPaneState, type TerminalPaneState } from '../lib/terminal-state';
import { getWallHandle, listWallHandles, registerWallHandle, stubWallHandle } from './wall/wall-handles';
import { installBrowserHost, installPaneWebview, mountWallHarness, reportRunning, waitUntil, type WallHarness } from './wall/wall-test-utils';
import { DEFAULT_WORKSPACE_ID } from '../lib/session-types';
import { clearTerminalActivity, setTerminalActivity } from '../lib/session-activity-store';
import { createAlertEpisode } from '../lib/alert-episode';
import * as terminalStateStore from '../lib/terminal-state-store';
import { resetTerminalPaneState, setTerminalUserTitle } from '../lib/terminal-state-store';
import { recordToolEvents } from '../lib/tool-events';
import { recordToolDirty, resetToolDirty } from '../lib/tool-dirty-store';
import { cancelEditorClose, confirmToolEditorsClose, getEditorClosePrompt, UNSAVED_TOOL_REFUSAL } from '../lib/tool-editor';
import { setWindowLabel } from '../lib/workspace-store';
import { clearExternalLinkConfirmation, getExternalLinkConfirmationSnapshot, requestExternalLinkConfirmation } from '../lib/external-link-confirmation';
import { installSurfaceIdPool, resetSurfaceIdPool } from '../lib/surface-ids';
import { cfg } from '../cfg';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createToolHost } from '../host/tool-host';
import { toolSemanticName } from './wall/tool-name';
import { parseToolLaunchLine, withoutToolLaunch } from '../lib/tool-launch-line';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// The real registry + fake platform are used; only the xterm-heavy TerminalPane is
// stubbed so panes mount cheaply. TerminalPanel still runs usePaneChrome (registering
// the leaf element) and renders this stub inside its pane div.
// `isFocused` is the Wall's focus decision for a pane (mode === 'passthrough' &&
// selected) — the real component turns it into an xterm `.focus()`. The stub
// reflects it as a data attribute so focus-transfer tests can assert on it.
vi.mock('./TerminalPane', async () => ({ TerminalPane: (await import('./wall/wall-test-utils')).StubTerminalPane }));

let harness: WallHarness;
let container: HTMLDivElement;
let root: Root;
let fake: FakePtyAdapter;

function leafCount(): number {
  return container.querySelectorAll('[data-lath-leaf]').length;
}

beforeEach(() => {
  resetSurfaceIdPool();
  fake = new FakePtyAdapter();
  setPlatform(fake);
  harness = mountWallHarness();
  ({ container, root } = harness);
});

afterEach(() => {
  cancelEditorClose();
  resetToolDirty();
  harness.dispose();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  // The activity store is Window-global, so a ring or TODO left on a pane id
  // would wear its alarm overlay in every later test that renders that id.
  clearTerminalActivity();
  // Browser controllers outlive the Wall that mounted them, like the ring above.
  disposeAllAgentBrowserSurfaceControllers();
});

const flush = (): Promise<void> => harness.flush();
const flushFrame = (): Promise<void> => harness.flushFrame();

/** The host's answer for an approved `storybook` tool. */
const okToolLookup = (key: string[] | null) => ({
  status: 'ok' as const,
  projectRoot: '/repo',
  path: '/repo/dormouse.yml',
  name: 'storybook',
  run: 'pnpm storybook',
  render: 'iframe' as const,
  port: 'announced' as const,
  key,
  warnings: [],
});

/** The shell in `id` is back at its prompt. */
const promptBack = (id: string): void => terminalRegistry.applyTerminalSemanticEvents(id, [{ type: 'promptStart' }]);
/** The commands typed into `id` so far, as the user knows them. */
const typedInto = (id: string): string[] => vi.mocked(fake.writePty).mock.calls
  .filter(([to]) => to === id).map(([, data]) => withoutToolLaunch(data.replace(/\r$/, '')));

/** `installBrowserHost`, on the adapter this file's tests read as `fake`. */
function hostBrowsers(...args: Parameters<typeof installBrowserHost>): ReturnType<typeof installBrowserHost> {
  const host = installBrowserHost(...args);
  fake = host.platform;
  return host;
}

describe('Wall on the Lath engine', () => {

  it('reattaches the Door itself when a persisted token names another Surface', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialDoors={[{
      id: 'surface:door-a', title: 'A',
      token: { leafId: 'surface:wrong', weight: 0.5, siblingId: 'surface:a', edge: 'right', index: 1, fingerprint: null },
    }]} />));
    await flush();
    await act(async () => { container.querySelector<HTMLElement>('[data-door-id="surface:door-a"] button')!.click(); });
    await flush();
    expect(container.querySelector('[data-lath-leaf="surface:door-a"]')).not.toBeNull();
    expect(container.querySelector('[data-lath-leaf="surface:wrong"]')).toBeNull();
    expect(container.querySelector('[data-door-id="surface:door-a"]')).toBeNull();
  });

  it('consumes dirty reports only for Tool-designated members, including minimized Tools', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialDoors={[{
      id: 'surface:tool-door', title: 'storybook', component: 'tool', tabComponent: 'tool',
      params: { surfaceType: 'tool', command: 'pnpm storybook', cwd: '/repo', toolName: 'storybook', toolRender: 'iframe', toolPort: 'announced' },
    }]} />));
    await flush();
    await act(async () => {
      recordToolDirty('surface:a', true);
      recordToolDirty('surface:tool-door', true);
    });
    expect(getWallHandle(DEFAULT_WORKSPACE_ID)!.dirtyToolIds()).toEqual(['surface:tool-door']);
    await act(async () => { await dispatchKill('surface:a'); });
    expect(getEditorClosePrompt()).toBeNull();
    // A command close refuses a dirty Tool rather than raising the prompt.
    expect(await dispatchKill('surface:tool-door')).toEqual({ ok: false, error: UNSAVED_TOOL_REFUSAL });
    expect(getEditorClosePrompt()).toBeNull();
  });

  it('names a dirty Tool in the close prompt by its target, else its title, with no frame mounted', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialDoors={[{
      id: 'surface:file-door', title: 'file', component: 'tool', tabComponent: 'tool',
      params: { surfaceType: 'tool', command: 'dor __view-markdown /repo/notes.md', cwd: '/repo', toolScope: 'builtin', toolName: 'markdown', toolTarget: '/repo/notes.md' },
    }, {
      id: 'surface:tool-door', title: 'storybook', component: 'tool', tabComponent: 'tool',
      params: { surfaceType: 'tool', command: 'pnpm storybook', cwd: '/repo', toolName: 'storybook', toolRender: 'iframe', toolPort: 'announced' },
    }]} />));
    await flush();
    await act(async () => {
      recordToolDirty('surface:file-door', true);
      recordToolDirty('surface:tool-door', true);
    });
    const close = confirmToolEditorsClose(['surface:file-door', 'surface:tool-door']);
    expect(getEditorClosePrompt()?.items.map((item) => item.label)).toEqual(['/repo/notes.md', 'storybook']);
    cancelEditorClose();
    expect(await close).toBe(false);
  });

  describe('a close a remote Client asked for', () => {
    const TOOL_ID = 'surface:tool-door';
    /** A Tool whose aux terminal's inspection waits to be told: by default the second, the close's own. */
    async function toolInAuxWait(consent: Parameters<typeof answerClientClose>[0], waitOn: 'first' | 'last' = 'last') {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialDoors={[{
        id: TOOL_ID, title: 'storybook', component: 'tool', tabComponent: 'tool',
        params: { surfaceType: 'tool', command: 'pnpm storybook', cwd: '/repo', toolName: 'storybook', toolRender: 'iframe', toolPort: 'announced' },
      }]} />));
      await flush();
      const aux: auxTerminals.AuxTerminal = { id: 'surface:aux', parentId: TOOL_ID };
      vi.spyOn(auxTerminals, 'getAux').mockImplementation((id) => (id === TOOL_ID ? aux : undefined));
      let inspected!: (busy: boolean) => void;
      const inspection = vi.spyOn(auxTerminals, 'auxHasWork').mockResolvedValue(false);
      if (waitOn === 'last') inspection.mockResolvedValueOnce(false);
      inspection.mockImplementationOnce(() => new Promise((resolve) => { inspected = resolve; }));
      const answer = answerClientClose(consent);
      await flush();
      return { answer, release: () => act(async () => { inspected(false); }) };
    }
    const stillThere = () => getWallHandle(DEFAULT_WORKSPACE_ID)!.surfaceIds().includes(TOOL_ID);

    it('refuses a terminal outright, whatever consent came', async () => {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
      await flush();
      expect(await answerClientClose({ surfaceId: 'surface:a', confirmed: true, unsaved: 'discard' })).toEqual([{ outcome: 'refused', message: TERMINAL_CLOSE_REFUSAL }]);
      expect(getWallHandle(DEFAULT_WORKSPACE_ID)!.surfaceIds()).toContain('surface:a');
    });

    it('keeps edits made after it read the Tool clean', async () => {
      const { answer, release } = await toolInAuxWait({ surfaceId: TOOL_ID, confirmed: true });
      await act(async () => { recordToolDirty(TOOL_ID, true); });
      await release();
      expect(await answer).toEqual([{ outcome: 'refused', message: UNSAVED_TOOL_REFUSAL }]);
      expect(stillThere()).toBe(true);
    });

    it('closes through a discard, which answered those edits', async () => {
      await act(async () => { recordToolDirty(TOOL_ID, true); });
      const { answer, release } = await toolInAuxWait({ surfaceId: TOOL_ID, confirmed: true, unsaved: 'discard' });
      await release();
      expect(await answer).toEqual([{ outcome: 'closed' }]);
      expect(stillThere()).toBe(false);
    });

    it('refuses a Tool that became a terminal during the wait', async () => {
      const { answer, release } = await toolInAuxWait({ surfaceId: TOOL_ID, confirmed: true });
      const original = browserSurface.surfaceKindFromParams;
      vi.spyOn(browserSurface, 'surfaceKindFromParams').mockImplementation((params) => (
        (params as { toolName?: string } | undefined)?.toolName ? 'terminal' : original(params)
      ));
      await release();
      expect(await answer).toEqual([{ outcome: 'refused', message: TERMINAL_CLOSE_REFUSAL }]);
      expect(stillThere()).toBe(true);
    });

    it('reports closed for a Tool the computer closed during its wait, never a terminal', async () => {
      const { answer, release } = await toolInAuxWait({ surfaceId: TOOL_ID }, 'first');
      expect((await dispatchKill(TOOL_ID))?.ok).toBe(true);
      expect(stillThere()).toBe(false);
      await release();
      expect(await answer).toEqual([{ outcome: 'closed' }]);
    });
  });

  /** The alarm treatment is the leaf overlay, so it must reach a ringing terminal
   *  through the engine's overlay slot and leave a quiet neighbour alone. */
  it('mounts the alarm overlay on a ringing terminal leaf', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} />));
    await flush();
    expect(container.querySelector('[data-alert-ring-state]')).toBeNull();

    await act(async () => { setTerminalActivity('surface:a', { status: 'ALERT_RINGING', episode: createAlertEpisode() }); });

    const overlays = container.querySelectorAll('[data-alert-ring-state="ringing"]');
    expect(overlays).toHaveLength(1);
    const leaf = overlays[0].closest('[data-lath-leaf]');
    expect(leaf?.querySelector('[data-session-id]')?.getAttribute('data-session-id')).toBe('surface:a');
  });

  it('releases input during context exit, cancels stale removal on reopen, and skips exit for reduced motion', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="passthrough" />));
    await flush();
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = query => ({ ...originalMatchMedia(query), matches: false });
    vi.useFakeTimers();
    try {
      const header = container.querySelector<HTMLElement>('[data-pane-header-for="surface:a"]')!;
      const open = () => act(async () => { header.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 90 })); });
      const close = () => act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="Close terminal context"]')!.click(); });
      await open();
      const menu = container.querySelector<HTMLElement>('[data-terminal-context]')!;
      await close();
      expect(menu.isConnected).toBe(true);
      expect(menu.hasAttribute('inert')).toBe(true);
      expect(container.querySelector('[data-session-id="surface:a"]')?.getAttribute('data-focused')).toBe('true');
      await act(async () => vi.advanceTimersByTime(100));
      await open();
      expect(menu.hasAttribute('inert')).toBe(false);
      expect(document.activeElement).toBe(menu);
      await act(async () => vi.advanceTimersByTime(200));
      expect(menu.isConnected).toBe(true);
      await close();
      await act(async () => vi.advanceTimersByTime(180));
      expect(menu.isConnected).toBe(false);
      window.matchMedia = originalMatchMedia;
      await open();
      await close();
      expect(container.querySelector('[data-terminal-context]')).toBeNull();
    } finally {
      window.matchMedia = originalMatchMedia;
      // Closing the focused menu made jsdom start its rendering interval on the
      // fake clock; run one frame so it settles, or it strands every later
      // requestAnimationFrame in this file.
      await act(async () => vi.advanceTimersByTime(20));
      vi.useRealTimers();
    }
  });

  it('leaves the source terminal unfocused when a context opened in command mode closes', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();
    const focus = vi.spyOn(terminalRegistry, 'focusSession');
    try {
      await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', bubbles: true, cancelable: true })); });
      const menu = container.querySelector<HTMLElement>('[data-terminal-context]')!;
      expect(menu).not.toBeNull();
      await act(async () => { menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })); });
      expect(menu.hasAttribute('inert') || !menu.isConnected).toBe(true);
      expect(focus).not.toHaveBeenCalledWith('surface:a', true);
    } finally {
      focus.mockRestore();
    }
  });

  it('focuses only the pane left in passthrough when two are entered within one frame', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />));
    await flush();
    const focus = vi.spyOn(terminalRegistry, 'focusSession');
    try {
      const press = (id: string) => container.querySelector(`[data-session-id="${id}"]`)!
        .dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      await act(async () => {
        press('surface:a');
        press('surface:b');
      });
      await flushFrame();
      const focused = focus.mock.calls.filter(([, on, target]) => on && target === undefined).map(([id]) => id);
      expect(focused).toEqual(['surface:b']);
    } finally {
      focus.mockRestore();
    }
  });

  it.each(['Enter', 'Escape'])('gives the passthrough terminal the keyboard back after %s closes its rename', async (key) => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="passthrough" />));
    await flush();
    const focus = vi.spyOn(terminalRegistry, 'focusSession');
    try {
      await act(async () => { container.querySelector<HTMLElement>('[data-pane-title-for="surface:a"]')!.click(); });
      const input = container.querySelector<HTMLInputElement>('[data-renaming-input-for="surface:a"]')!;
      expect(input).not.toBeNull();
      focus.mockClear();
      await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
      expect(container.querySelector('[data-renaming-input-for="surface:a"]')).toBeNull();
      await flushFrame();
      expect(focus).toHaveBeenCalledWith('surface:a', true);
    } finally {
      focus.mockRestore();
    }
  });

  it.each([false, true])('gives the passthrough terminal the keyboard back after the last dialog closes (another field focused: %s)', async (elsewhere) => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="passthrough" />));
    await flush();
    const focus = vi.spyOn(terminalRegistry, 'focusSession');
    const field = document.body.appendChild(document.createElement('input'));
    try {
      await act(async () => { requestExternalLinkConfirmation('https://example.com/'); });
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
      focus.mockClear();
      await act(async () => {
        clearExternalLinkConfirmation();
        if (elsewhere) field.focus();
      });
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      await flushFrame();
      expect(focus.mock.calls.some(([id, focused]) => id === 'surface:a' && focused)).toBe(!elsewhere);
    } finally {
      field.remove();
      focus.mockRestore();
    }
  });

  it('lists a running terminal with the command line its shell reported', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();
    vi.spyOn(terminalRegistry, 'getTerminalPaneStateSnapshot').mockReturnValue(new Map([['surface:a', createTerminalPaneState({
      currentCommand: {
        id: 'run-1', rawCommandLine: 'npm run dev --host', displayCommand: 'npm run dev', cwdAtStart: null, startedAt: 0, source: 'osc633_E',
      },
    })]]));
    let response: { result?: { surfaces: Array<{ command: string | null; commandLine?: string }> } } | undefined;
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: { method: SURFACE_CONTROL_METHODS.list, params: {}, respond: (r: typeof response) => { response = r; } },
      }));
    });
    await flush();
    expect(response?.result?.surfaces[0]?.command).toBe('npm run dev');
    expect(response?.result?.surfaces[0]?.commandLine).toBe('npm run dev --host');
  });

  it('cancels an ensure restart before a late prompt can relaunch its command', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();
    const cwd = { path: '/repo', pathKind: 'posix', isRemote: false, source: 'osc633', updatedAt: 0 } as const;
    let state: TerminalPaneState = createTerminalPaneState({
      cwd,
      currentCommand: {
        id: 'run-1', rawCommandLine: 'pnpm dev', displayCommand: 'pnpm dev',
        cwdAtStart: cwd, startedAt: 0, source: 'osc633_E',
      },
    });
    vi.spyOn(terminalStateStore, 'getTerminalPaneState').mockImplementation(() => state);
    vi.spyOn(terminalStateStore, 'isPaneOscDriven').mockReturnValue(true);
    const writeSpy = vi.spyOn(fake, 'writePty');
    const controller = new AbortController();
    const respond = vi.fn();
    vi.useFakeTimers();
    try {
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.ensure,
            params: { command: ['pnpm', 'dev'], cwd: '/repo', restart: true },
            signal: controller.signal,
            respond,
          },
        }));
      });
      expect(writeSpy).toHaveBeenCalledWith('surface:a', '\x03');
      expect(respond).not.toHaveBeenCalled();
      await act(async () => { controller.abort(); });
      expect(respond).toHaveBeenCalledWith({ ok: false, error: "surface 'surface:a' restart was cancelled" });
      state = createTerminalPaneState({ cwd });
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(writeSpy.mock.calls).toEqual([['surface:a', '\x03']]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses an ensure restart, interrupting nothing, when the shell runs somewhere other than the directory it reported', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();
    const cwd = { path: '/repo', pathKind: 'posix', isRemote: false, source: 'osc633', updatedAt: 0 } as const;
    vi.spyOn(terminalStateStore, 'getTerminalPaneState').mockReturnValue(createTerminalPaneState({
      cwd,
      currentCommand: {
        id: 'run-1', rawCommandLine: 'pnpm dev', displayCommand: 'pnpm dev',
        cwdAtStart: cwd, startedAt: 0, source: 'osc633_E',
      },
    }));
    vi.spyOn(terminalStateStore, 'isPaneOscDriven').mockReturnValue(true);
    vi.spyOn(fake, 'getCwd').mockResolvedValue('/elsewhere');
    const writeSpy = vi.spyOn(fake, 'writePty');
    const respond = vi.fn();
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: {
          method: SURFACE_CONTROL_METHODS.ensure,
          params: { command: ['pnpm', 'dev'], cwd: '/repo', restart: true },
          respond,
        },
      }));
    });
    await waitUntil(() => respond.mock.calls.length > 0);
    expect(respond).toHaveBeenCalledWith({ ok: false, error: "surface 'surface:a' does not run in /repo" });
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it('restarts when the host finds the shell in the reported directory under another spelling, as through a link', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();
    const cwd = { path: '/tmp/repo', pathKind: 'posix', isRemote: false, source: 'osc633', updatedAt: 0 } as const;
    let state: TerminalPaneState = createTerminalPaneState({
      cwd,
      currentCommand: {
        id: 'run-1', rawCommandLine: 'pnpm dev', displayCommand: 'pnpm dev',
        cwdAtStart: cwd, startedAt: 0, source: 'osc633_E',
      },
    });
    vi.spyOn(terminalStateStore, 'getTerminalPaneState').mockImplementation(() => state);
    vi.spyOn(terminalStateStore, 'isPaneOscDriven').mockReturnValue(true);
    // The process directory is physical; the host resolves both to compare.
    vi.spyOn(fake, 'getCwd').mockResolvedValue('/private/tmp/repo');
    const context = fake.terminalContext.bind(fake);
    vi.spyOn(fake, 'terminalContext').mockImplementation(async (request) => request.op === 'runsIn' ? { runsIn: true } : context(request));
    const controller = new AbortController();
    const writeSpy = vi.spyOn(fake, 'writePty').mockImplementation((_id, data) => {
      if (data !== '\x03') return;
      state = createTerminalPaneState({ cwd });
      queueMicrotask(() => controller.abort());
    });
    const respond = vi.fn();
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: {
          method: SURFACE_CONTROL_METHODS.ensure,
          params: { command: ['pnpm', 'dev'], cwd: '/tmp/repo', restart: true },
          signal: controller.signal,
          respond,
        },
      }));
    });
    await waitUntil(() => respond.mock.calls.length > 0);
    // Past the directory check: the interrupt went out.
    expect(writeSpy.mock.calls).toEqual([['surface:a', '\x03']]);
  });

  it('cancels an ensure restart even when the prompt is already back before the wait', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();
    const cwd = { path: '/repo', pathKind: 'posix', isRemote: false, source: 'osc633', updatedAt: 0 } as const;
    let state: TerminalPaneState = createTerminalPaneState({
      cwd,
      currentCommand: {
        id: 'run-1', rawCommandLine: 'pnpm dev', displayCommand: 'pnpm dev',
        cwdAtStart: cwd, startedAt: 0, source: 'osc633_E',
      },
    });
    vi.spyOn(terminalStateStore, 'getTerminalPaneState').mockImplementation(() => state);
    vi.spyOn(terminalStateStore, 'isPaneOscDriven').mockReturnValue(true);
    const controller = new AbortController();
    // The interrupt lands on a prompt synchronously, so the wait resolves without
    // polling; the cancel is queued ahead of that resolution's continuation.
    const writeSpy = vi.spyOn(fake, 'writePty').mockImplementation((_id, data) => {
      if (data !== '\x03') return;
      state = createTerminalPaneState({ cwd });
      queueMicrotask(() => controller.abort());
    });
    const respond = vi.fn();
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: {
          method: SURFACE_CONTROL_METHODS.ensure,
          params: { command: ['pnpm', 'dev'], cwd: '/repo', restart: true },
          signal: controller.signal,
          respond,
        },
      }));
    });
    expect(respond).toHaveBeenCalledWith({ ok: false, error: "surface 'surface:a' restart was cancelled" });
    expect(writeSpy.mock.calls).toEqual([['surface:a', '\x03']]);
  });

  it('answers a second ensure for the same command with the Surface the first is still launching', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();
    vi.spyOn(terminalRegistry, 'getDefaultShellOpts').mockReturnValue({ shell: '/bin/bash' });
    const ensure = async (cwd = '/repo') => {
      let response: { ok: boolean; result?: { status: string; surfaceId: string } } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.ensure,
            params: { command: ['pnpm', 'dev'], cwd, surface: 'surface:a' },
            respond: (r: typeof response) => { response = r; },
          },
        }));
      });
      await waitUntil(() => response !== undefined);
      return response!;
    };
    const first = await ensure();
    expect(first.result?.status).toBe('created');
    // Typed, but not yet reported by the new shell.
    const second = await ensure();
    expect(second.result?.status).toBe('existing');
    expect(second.result?.surfaceId).toBe(first.result?.surfaceId);
    expect(leafCount()).toBe(2);
    const sibling = await ensure('/repo ');
    expect(sibling.result?.status).toBe('created');
    act(() => terminalRegistry.removeTerminalPaneState(sibling.result!.surfaceId));
    act(() => terminalRegistry.removeTerminalPaneState(first.result!.surfaceId));
  });

  it('fails an unintegrated ensure once its wall-clock ceiling passes, however few ticks ran', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();
    vi.spyOn(terminalStateStore, 'hasLaunchPrompt').mockReturnValue(false);
    vi.spyOn(terminalRegistry, 'getDefaultShellOpts').mockReturnValue({ shell: '/bin/bash' });
    const respond = vi.fn();
    vi.useFakeTimers();
    try {
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.ensure,
            params: { command: ['pnpm', 'dev'], cwd: '/repo', surface: 'surface:a' },
            respond,
          },
        }));
      });
      // A hidden webview's timers run about once a second: the clock moves on
      // while the poll ticks only twice.
      vi.setSystemTime(Date.now() + 8_000);
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(respond).toHaveBeenCalledTimes(1);
      expect(respond.mock.calls[0][0].ok).toBe(false);
      expect(respond.mock.calls[0][0].error).toMatch(/requires OSC 633 shell integration/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails an ensure whose new shell exits before its command is written as an ended shell, not missing integration', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();
    vi.spyOn(terminalStateStore, 'hasLaunchPrompt').mockReturnValue(false);
    vi.spyOn(terminalRegistry, 'getDefaultShellOpts').mockReturnValue({ shell: '/bin/zsh' });
    const spawned: string[] = [];
    const stop = fake.onPtySpawn(({ id }) => { spawned.push(id); });
    const respond = vi.fn();
    try {
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.ensure,
            params: { command: ['pnpm', 'dev'], cwd: '/repo', surface: 'surface:a' },
            respond,
          },
        }));
      });
      await waitUntil(() => spawned.length > 0);
      // The stubbed pane registers no entry; this one exits as `handleExit` marks it.
      const entry = { untouched: true, cleanup() {}, element: document.createElement('div'), terminal: { dispose() {} } } as unknown as TerminalEntry;
      registry.set(spawned[0], entry);
      await flush();
      expect(respond).not.toHaveBeenCalled();
      entry.exited = true;
      await waitUntil(() => respond.mock.calls.length > 0);
      expect(respond.mock.calls[0][0]).toEqual({ ok: false, error: "the new surface's shell ended before its command was written" });
    } finally {
      stop();
      registry.delete(spawned[0]);
    }
  });

  it('removes an unintegrated ensure split as soon as its client cancels', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();
    vi.spyOn(terminalStateStore, 'hasLaunchPrompt').mockReturnValue(false);
    vi.spyOn(terminalRegistry, 'getDefaultShellOpts').mockReturnValue({ shell: '/bin/bash' });
    const controller = new AbortController();
    const respond = vi.fn();
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: {
          method: SURFACE_CONTROL_METHODS.ensure,
          params: { command: ['pnpm', 'dev'], cwd: '/repo', surface: 'surface:a' },
          signal: controller.signal,
          respond,
        },
      }));
    });
    expect(leafCount()).toBe(2);
    expect(respond).not.toHaveBeenCalled();
    await act(async () => { controller.abort(); });
    expect(respond).toHaveBeenCalledWith({ ok: false, error: 'ensure was cancelled' });
    await flush();
    expect(leafCount()).toBe(1);
    expect(container.querySelector('[data-lath-leaf="surface:a"]')).not.toBeNull();
  });

  it('renders a pane through LathHost, splits via wallActions, kills, and persists the Lath layout on save', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();

    // 1. A pane renders through LathHost (the stable Lath leaf div).
    expect(container.querySelector('.lath-host')).not.toBeNull();
    expect(container.querySelector('[data-lath-leaf="surface:a"]')).not.toBeNull();
    expect(leafCount()).toBe(1);

    // 2. A split via wallActions (keyboard `|` → onSplitH → addSplitPanel) adds a leaf.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '|', bubbles: true }));
    });
    await flush();
    expect(leafCount()).toBe(2);
    const focusedAfterSplit = Array.from(container.querySelectorAll<HTMLElement>('[data-session-id]'))
      .filter((el) => el.dataset.focused === 'true');
    expect(focusedAfterSplit).toHaveLength(1);
    expect(focusedAfterSplit[0].dataset.sessionId).not.toBe('surface:a');

    // 3. Kill the split's surface:1 (dor kill, dangerously) → back to one leaf.
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: {
          method: SURFACE_CONTROL_METHODS.kill,
          params: { surface: 'surface:1', confirmation: { mode: 'dangerously' } },
          respond: () => {},
        },
      }));
    });
    await flush();
    expect(leafCount()).toBe(1);

    // 4. A save (flushed via pagehide) writes the Lath layout.
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
    });
    await flush();
    await flush();

    const saved = fake.getState() as { version?: number; lathLayout?: { version?: number; leafMeta?: Record<string, unknown> } } | null;
    expect(saved).not.toBeNull();
    expect(saved!.version).toBe(4);
    expect(saved!.lathLayout).toBeDefined();
    expect(saved!.lathLayout!.version).toBe(1);
    // The surviving pane is present in the Lath layout's leaf meta.
    expect(Object.keys(saved!.lathLayout!.leafMeta ?? {})).toContain('surface:a');
  });

  it('saves on pagehide without waiting on a CWD probe the unloading page never hears back from', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();
    const saveState = vi.spyOn(fake, 'saveState');
    vi.spyOn(fake, 'getCwd').mockReturnValue(new Promise(() => {}));
    await act(async () => window.dispatchEvent(new Event('pagehide')));
    expect(saveState).toHaveBeenCalledWith(expect.objectContaining({ panes: [expect.objectContaining({ id: 'surface:a' })] }));
  });

  it('saves a Session\'s first input at once, not on the heartbeat', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();
    await act(async () => { await getWallHandle(DEFAULT_WORKSPACE_ID)!.flushPersistence(); });
    registry.set('surface:a', { untouched: true, terminal: { focus() {}, blur() {} } } as unknown as TerminalEntry);
    try {
      const saveState = vi.spyOn(fake, 'saveState');
      await act(async () => { markSessionTouched('surface:a'); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, SESSION_SAVE_DEBOUNCE_MS + 200)); });
      const saved = saveState.mock.calls.at(-1)?.[0] as { panes?: { id: string; untouched: boolean }[] } | undefined;
      expect(saved?.panes?.find(pane => pane.id === 'surface:a')?.untouched).toBe(false);
    } finally {
      registry.delete('surface:a');
    }
  });

  it('saves on pagehide while a probing save is still waiting on its CWD answer', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />));
    await flush();
    const saveState = vi.spyOn(fake, 'saveState');
    vi.spyOn(fake, 'getCwd').mockReturnValue(new Promise(() => {}));
    // A Session exiting flushes a save, which then waits on the probe forever.
    await act(async () => fake.killPty('surface:b'));
    expect(saveState).not.toHaveBeenCalled();
    await act(async () => window.dispatchEvent(new Event('pagehide')));
    expect(saveState).toHaveBeenCalledWith(expect.objectContaining({ panes: expect.arrayContaining([expect.objectContaining({ id: 'surface:a' })]) }));
  });

  it.each(['split', 'close', 'minimize', 'no change'] as const)('validates the transfer snapshot after %s during its CWD probe', async (change) => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();
    const handle = getWallHandle(DEFAULT_WORKSPACE_ID)!;
    await act(async () => { await handle.flushPersistence(); });
    let resolveCwd!: (cwd: string) => void;
    vi.spyOn(fake, 'getCwd').mockResolvedValue('/fresh')
      .mockImplementationOnce(() => new Promise(resolve => { resolveCwd = resolve; }));
    const prepared = handle.prepareWorkspaceTransfer();
    const outcome = prepared.then(() => 'accepted', error => error.message);
    await act(async () => {
      if (change === 'close') {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
          method: SURFACE_CONTROL_METHODS.kill,
          params: { surface: 'surface:a', confirmation: { mode: 'dangerously' } },
          respond: () => {},
        } }));
      } else if (change === 'minimize') container.querySelector<HTMLButtonElement>('[data-lath-leaf="surface:a"] [aria-label="Minimize"]')!.click();
      else if (change === 'split') window.dispatchEvent(new KeyboardEvent('keydown', { key: '|', bubbles: true }));
    });
    await flush();
    if (change === 'split') expect(handle.surfaceIds()).toHaveLength(2);
    else if (change === 'close') expect(handle.surfaceIds()).not.toContain('surface:a');
    else if (change === 'minimize') expect(handle.serializeNow().doors).toEqual([expect.objectContaining({ id: 'surface:a' })]);
    resolveCwd('/fresh');
    expect(await outcome).toBe(change === 'no change' ? 'accepted' : 'Workspace changed while preparing its move; try again');
    if (change === 'no change') expect((await prepared).payload.workspace.session.panes).toEqual([expect.objectContaining({ id: 'surface:a', cwd: '/fresh' })]);
  });

  it.each(['keyboard split', 'host split', 'host replace', 'header kill', 'split', 'iframe', 'kill'] as const)('keeps Workspace membership stable during a transfer: %s', async (action) => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();
    const handle = getWallHandle(DEFAULT_WORKSPACE_ID)!;
    const respond = vi.fn();
    setWorkspaceTransferPending(DEFAULT_WORKSPACE_ID, true);
    try {
      await act(async () => {
        if (action === 'keyboard split') window.dispatchEvent(new KeyboardEvent('keydown', { key: '|', bubbles: true }));
        else if (action === 'host split' || action === 'host replace') window.dispatchEvent(new CustomEvent('dormouse:new-terminal', { detail: { replaceUntouched: action === 'host replace' } }));
        else if (action === 'header kill') container.querySelector<HTMLButtonElement>('[data-lath-leaf="surface:a"] [aria-label="Kill"]')!.click();
        else handle.handleDorControl({
          requestId: 'transfer',
          method: SURFACE_CONTROL_METHODS[action],
          params: { surface: 'surface:a', direction: 'right', url: 'http://localhost:8080', confirmation: { mode: 'dangerously' } },
          respond,
        });
      });
      await flush();
      expect(handle.surfaceIds()).toEqual(['surface:a']);
      if (action === 'split' || action === 'iframe' || action === 'kill') {
        expect(respond).toHaveBeenCalledWith({ ok: false, error: expect.stringMatching(/transferring/i) });
      }
    } finally { setWorkspaceTransferPending(DEFAULT_WORKSPACE_ID, false); }
  });

  it('refuses a close whose aux terminal inspection finishes after a transfer starts', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();
    const aux: auxTerminals.AuxTerminal = { id: 'surface:aux-a', parentId: 'surface:a' };
    vi.spyOn(auxTerminals, 'getAux').mockReturnValue(aux);
    let inspected!: (busy: boolean) => void;
    vi.spyOn(auxTerminals, 'auxHasWork').mockImplementationOnce(() => new Promise(resolve => { inspected = resolve; }));
    const handle = getWallHandle(DEFAULT_WORKSPACE_ID)!;
    const respond = vi.fn();
    handle.handleDorControl({ requestId: 'kill', method: SURFACE_CONTROL_METHODS.kill,
      params: { surface: 'surface:a', confirmation: { mode: 'dangerously' } }, respond });
    setWorkspaceTransferPending(DEFAULT_WORKSPACE_ID, true);
    try {
      await act(async () => { inspected(false); });
      await flush();
      expect(handle.surfaceIds()).toEqual(['surface:a']);
      expect(respond).toHaveBeenCalledWith({ ok: false, error: 'Workspace is transferring' });
    } finally { setWorkspaceTransferPending(DEFAULT_WORKSPACE_ID, false); }
  });

  it('leaves keys typed into an aux terminal a refused kill reveals to nothing but that terminal', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="passthrough" />));
    await flush();
    vi.spyOn(auxTerminals, 'getAux').mockReturnValue({ id: 'surface:aux-a', parentId: 'surface:a' });
    vi.spyOn(auxTerminals, 'openAux').mockResolvedValue({ id: 'surface:aux-a', parentId: 'surface:a' });
    vi.spyOn(auxTerminals, 'auxHasWork').mockResolvedValue(true);
    const promote = vi.spyOn(auxTerminals, 'beginPromotion');
    const reset = vi.spyOn(auxTerminals, 'resetAux').mockResolvedValue();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-lath-leaf="surface:a"] button[aria-label="Kill"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();
    await flushFrame();
    expect(document.querySelector('[data-terminal-context]')?.getAttribute('data-context-mode')).toBe('aux');
    // Whatever holds focus, no letter or digit typed next acts on the context.
    for (const key of 'ls -lo pnpm test:e2e echo') {
      await act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
    }
    await flush();
    expect(promote).not.toHaveBeenCalled();
    expect(reset).not.toHaveBeenCalled();
    expect(document.querySelector('[data-terminal-context] [role="dialog"]')).toBeNull();
    expect(document.querySelector('[data-terminal-context]')?.getAttribute('data-context-mode')).toBe('aux');
  });

  it('allows a split again after a transfer is handed back', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();
    setWorkspaceTransferPending(DEFAULT_WORKSPACE_ID, true);
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: '|', bubbles: true })));
    setWorkspaceTransferPending(DEFAULT_WORKSPACE_ID, false);
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: '|', bubbles: true })));
    await flush();
    expect(getWallHandle(DEFAULT_WORKSPACE_ID)!.surfaceIds()).toHaveLength(2);
  });

  it('still publishes fresh CWDs from an ordinary Workspace save when the layout changes during its probe', async () => {
    await act(async () => root.render(<Wall workspaceId={DEFAULT_WORKSPACE_ID} initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();
    const handle = getWallHandle(DEFAULT_WORKSPACE_ID)!;
    await act(async () => { await handle.flushPersistence(); });
    let resolveCwd!: (cwd: string) => void;
    vi.spyOn(fake, 'getCwd').mockResolvedValue('/fresh')
      .mockImplementationOnce(() => new Promise(resolve => { resolveCwd = resolve; }));
    const saving = handle.flushPersistence();
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: '|', bubbles: true })));
    await act(async () => { resolveCwd('/fresh'); await saving; });
    expect(previousWorkspaceSession(DEFAULT_WORKSPACE_ID)?.panes.find(p => p.id === 'surface:a')?.cwd).toBe('/fresh');
  });

  it('honors a no-probe flush queued behind a probing save', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();
    const handle = getWallHandle(DEFAULT_WORKSPACE_ID)!;
    await act(async () => { await handle.flushPersistence(); });
    let resolveCwd!: (cwd: string) => void;
    const probe = vi.spyOn(fake, 'getCwd').mockResolvedValue('/unexpected')
      .mockImplementationOnce(() => new Promise((resolve) => { resolveCwd = resolve; }));
    await act(async () => {
      const first = handle.flushPersistence();
      const last = handle.flushPersistence({ probeCwd: false });
      resolveCwd('/retained');
      await Promise.all([first, last]);
    });
    expect(probe).toHaveBeenCalledTimes(1);
    expect((fake.getState() as PersistedSession).panes[0].cwd).toBe('/retained');
  });

  it('probes for a normal flush queued behind a no-probe save', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();
    const handle = getWallHandle(DEFAULT_WORKSPACE_ID)!;
    await act(async () => { await handle.flushPersistence(); });
    const probe = vi.spyOn(fake, 'getCwd').mockResolvedValue('/fresh');
    await act(async () => {
      const first = handle.flushPersistence({ probeCwd: false });
      const last = handle.flushPersistence();
      await Promise.all([first, last]);
    });
    expect(probe).toHaveBeenCalledTimes(1);
    expect((fake.getState() as PersistedSession).panes[0].cwd).toBe('/fresh');
  });

  it('manual keyboard splits enter passthrough on the new pane immediately', async () => {
    const onEvent = vi.fn();
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" onEvent={onEvent} />);
    });
    await flush();
    onEvent.mockClear();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '|', bubbles: true }));
    });
    await flush();

    const panes = Array.from(container.querySelectorAll<HTMLElement>('[data-session-id]'));
    const newPane = panes.find((pane) => pane.dataset.sessionId !== 'surface:a');
    expect(newPane?.dataset.focused).toBe('true');
    expect(panes.find((pane) => pane.dataset.sessionId === 'surface:a')?.dataset.focused).toBe('false');
    expect(onEvent).toHaveBeenCalledWith({ type: 'modeChange', mode: 'passthrough' });
    expect(onEvent).toHaveBeenCalledWith({ type: 'selectionChange', id: newPane?.dataset.sessionId, kind: 'pane' });
  });

  it('host New Terminal actions enter passthrough on the spawned pane', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();

    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:new-terminal', {
        detail: { shell: '/bin/zsh', name: 'zsh' },
      }));
    });
    await flush();

    const panes = Array.from(container.querySelectorAll<HTMLElement>('[data-session-id]'));
    const newPane = panes.find((pane) => pane.dataset.sessionId !== 'surface:a');
    expect(newPane?.dataset.focused).toBe('true');
    expect(panes.find((pane) => pane.dataset.sessionId === 'surface:a')?.dataset.focused).toBe('false');
  });

  it("fails a killed Surface's id, and never mints its number again", async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();

    // Split → the new pane is surface:1.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '|', bubbles: true }));
    });
    await flush();

    const request = async (method: string, params: Record<string, unknown>) => {
      let response: { ok: boolean; error?: string; result?: { surfaces: Array<{ id: string }> } } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: { method, params, respond: (r: typeof response) => { response = r; } },
        }));
      });
      await flush();
      return response;
    };
    expect(await request(SURFACE_CONTROL_METHODS.kill, { surface: 'surface:1', confirmation: { mode: 'dangerously' } })).toMatchObject({ ok: true });

    // Manual split entered passthrough; return to command mode before splitting
    // again. The fresh pane must be surface:2, never a reused surface:1.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', code: 'AltLeft', location: 1, bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', code: 'AltRight', location: 2, bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '|', bubbles: true }));
    });
    await flush();

    expect((await request(SURFACE_CONTROL_METHODS.list, {}))?.result?.surfaces.map((s) => s.id)).toEqual(['surface:2', 'surface:a']);
    expect(await request(SURFACE_CONTROL_METHODS.read, { surface: 'surface:1' })).toEqual({ ok: false, error: "surface 'surface:1' was not found" });
  });

  it('drops a binaryPath that is not an agent-browser without failing the request', async () => {
    const { requests } = hostBrowsers();
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();

    let response: { ok: boolean; error?: string; result?: { surfaceId: string } } | undefined;
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: {
          method: SURFACE_CONTROL_METHODS.browser,
          params: { provider: 'agent-browser', session: 'dormouse_1_gate', binaryPath: '/usr/bin/curl' },
          respond: (r: typeof response) => { response = r; },
        },
      }));
    });
    await flush();

    // The surface opens; the path simply does not travel with it.
    expect(response?.ok).toBe(true);
    expect(response?.error).toBeUndefined();
    expect(response?.result?.surfaceId).toBeTruthy();
    expect(requests('attach')[0]).toEqual({ provider: 'agent-browser', binding: { session: 'dormouse_1_gate' }, op: 'attach' });
  });

  it('streams from a port `dor agent-browser` read itself, asking the host nothing; a Playwright port is the host\'s to report', async () => {
    // An agent-browser that writes no state files, or keeps them in a socket
    // directory of its own, is one the host cannot find
    // (docs/specs/dor-browser.md → "agent-browser").
    const { browser, requests } = hostBrowsers({ attach: async () => ({ ok: false, error: 'not running' }) });
    await act(async () => { root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />); });
    await flush();
    const bind = async (params: Record<string, unknown>) => {
      let response: { ok: boolean; error?: string; result?: { surfaceId: string } } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: { method: SURFACE_CONTROL_METHODS.browser, params, respond: (r: typeof response) => { response = r; } },
        }));
      });
      await flush();
      return response;
    };

    const bound = await bind({ provider: 'agent-browser', session: 'mine', wsPort: 61218 });
    expect(bound?.ok).toBe(true);
    expect(requests('attach')).toEqual([]);
    expect(browser).toHaveBeenCalledWith(expect.objectContaining({ op: 'view', stream: 61218 }));

    expect((await bind({ provider: 'playwright', session: 'dormouse_pw_x', cwd: '/project', wsPort: 61219 }))?.ok).toBe(false);
    expect(requests('attach')).toEqual([{ provider: 'playwright', binding: { session: 'dormouse_pw_x', cwd: '/project' }, op: 'attach' }]);
  });

  it.each([
    ['an iframe', SURFACE_CONTROL_METHODS.iframe, { url: 'http://localhost:5173/', fresh: true }],
    ['a terminal', SURFACE_CONTROL_METHODS.split, { direction: 'right' }],
  ] as const)('creates %s Surface minimized without changing the layout, and restores it beside its reference', async (_kind, method, params) => {
    hostBrowsers();
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    // A terminal born a Door gets its Session at once; jsdom has no renderer for it.
    const terminalSpy = vi.spyOn(terminalRegistry, 'getOrCreateTerminal').mockImplementation(() => ({}) as ReturnType<typeof terminalRegistry.getOrCreateTerminal>);
    try {
      // Along the row: a split beside surface:a then a remove would leave 1/3 | 2/3.
      const row = { root: { kind: 'split' as const, dir: 'row' as const, children: [
        { node: { kind: 'leaf' as const, id: 'surface:a' }, weight: 0.5 },
        { node: { kind: 'leaf' as const, id: 'surface:b' }, weight: 0.5 },
      ] } };
      await act(async () => root.render(<Wall initialMode="command" restoredLathLayout={{
        version: 1,
        tree: row,
        leafMeta: {
          'surface:a': { component: 'terminal', tabComponent: 'terminal', title: 'a' },
          'surface:b': { component: 'terminal', tabComponent: 'terminal', title: 'b' },
        },
      }} />));
      await flush();
      const savedTree = async () => {
        await act(async () => { await getWallHandle(DEFAULT_WORKSPACE_ID)!.flushPersistence(); });
        return (fake.getState() as { lathLayout?: { tree?: unknown } }).lathLayout?.tree;
      };
      expect(await savedTree()).toEqual(row);

      let response: { ok: boolean; result?: { surfaceId: string; minimized: boolean } } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: { method, params: { ...params, minimized: true, focus: false }, surfaceId: 'surface:a', respond: (r: typeof response) => { response = r; } },
        }));
      });
      await flush();
      expect(response).toMatchObject({ ok: true, result: { minimized: true } });
      const id = response!.result!.surfaceId;
      expect(await savedTree()).toEqual(row);
      // A browser keeps its DOM mounted while a Door; a terminal mounts nothing.
      expect(container.querySelector(`[data-lath-leaf="${id}"]`)?.hasAttribute('data-lath-parked') ?? false).toBe(method !== SURFACE_CONTROL_METHODS.split);

      await act(async () => { container.querySelector<HTMLElement>(`[data-door-id="${id}"] button`)!.click(); });
      await flush();
      const restored = await savedTree() as { root: { children: { node: { id?: string } }[] } };
      expect(restored.root.children.map((child) => child.node.id)).toEqual(['surface:a', id, 'surface:b']);
    } finally {
      untouchedSpy.mockRestore();
      terminalSpy.mockRestore();
    }
  });

  it('opens a browser born a Door with --minimize, which its key still finds, and leaves a reused one as it is', async () => {
    const { browser } = hostBrowsers();
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    try {
      await act(async () => { root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />); });
      await flush();
      const control = async (method: string, params: Record<string, unknown>) => {
        let response: { ok: boolean; error?: string; result?: { binding?: { session: string }; status?: string; surfaceId?: string; minimized?: boolean } } | undefined;
        await act(async () => {
          window.dispatchEvent(new CustomEvent('dormouse:control-request', {
            detail: { method, params, surfaceId: 'surface:a', respond: (r: typeof response) => { response = r; } },
          }));
        });
        await flush();
        return response;
      };
      const bind = (key: string, extra: Record<string, unknown> = {}) =>
        control(SURFACE_CONTROL_METHODS.browser, { provider: 'agent-browser', key, session: `dormouse_1_${key}`, wsPort: 61218, focus: false, ...extra });

      const hidden = await bind('app', { minimized: true });
      expect(hidden).toMatchObject({ ok: true, result: { status: 'created', minimized: true } });
      const id = hidden!.result!.surfaceId!;
      // Parked, not laid out: its stream still attaches while it is a Door.
      expect(container.querySelector(`[data-door-id="${id}"]`)).not.toBeNull();
      expect(container.querySelector(`[data-lath-leaf="${id}"]`)?.hasAttribute('data-lath-parked')).toBe(true);
      expect(browser).toHaveBeenCalledWith(expect.objectContaining({ op: 'view', stream: 61218 }));

      // A later command for the key finds it, and binding again leaves it minimized.
      expect(await control(SURFACE_CONTROL_METHODS.resolveBrowser, { provider: 'agent-browser', key: 'app' }))
        .toMatchObject({ ok: true, result: { binding: { session: 'dormouse_1_app' }, fresh: false } });
      for (const extra of [{}, { minimized: true }]) {
        expect(await bind('app', extra)).toMatchObject({ ok: true, result: { status: 'existing', surfaceId: id, minimized: true } });
      }
      expect(container.querySelector(`[data-door-id="${id}"]`)).not.toBeNull();

      // A shown browser stays shown.
      const shown = await bind('docs');
      expect(shown).toMatchObject({ ok: true, result: { status: 'created', minimized: false } });
      expect(await bind('docs', { minimized: true })).toMatchObject({ ok: true, result: { status: 'existing', surfaceId: shown!.result!.surfaceId, minimized: false } });

      // Restored, it lays out like any other Door.
      await act(async () => { container.querySelector<HTMLElement>(`[data-door-id="${id}"] button`)!.click(); });
      await flush();
      expect(container.querySelector(`[data-lath-leaf="${id}"]`)?.hasAttribute('data-lath-parked')).toBe(false);
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('reports the measured browser viewport and persists an explicit fixed size', async () => {
    let actual = { width: 1440, height: 900, dpr: 1 };
    const { requests } = hostBrowsers({
      measure: async () => ({ ok: true, viewport: actual }),
      viewport: async (request) => {
        actual = { width: request.width, height: request.height, dpr: request.dpr ?? actual.dpr };
        return { ok: true };
      },
    });
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();
    const id = await dispatchAgentBrowser({ session: 'viewport-session', wsPort: 4321 });
    const control = async (setting?: unknown) => {
      let response: { ok: boolean; result?: { requested: unknown; actual: unknown }; error?: string } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
          method: SURFACE_CONTROL_METHODS.browserViewport,
          params: { provider: 'agent-browser', surface: id, ...(setting ? { setting } : {}) },
          respond: (value: typeof response) => { response = value; },
        } }));
      });
      return response;
    };
    expect((await control())?.result?.actual).toEqual(actual);
    const result = await control({ mode: 'fixed', width: 390, height: 844 });
    expect(result).toMatchObject({ ok: true, result: { requested: { mode: 'fixed', width: 390, height: 844 }, actual: { width: 390, height: 844, dpr: 1 } } });
    expect(requests('viewport')).toEqual([expect.objectContaining({ width: 390, height: 844 })]);
  });

  it('answers a browser Surface\'s diagnostics from its controller and its host, and names the right command for another provider', async () => {
    hostBrowsers({ diagnostics: async () => ({ ok: true, diagnostics: { views: [{ upstream: 'open' }] } }) });
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();
    const id = await dispatchAgentBrowser({ session: 'diag-session', wsPort: 4321 });
    const control = async (params: Record<string, unknown>) => {
      let response: { ok: boolean; result?: Record<string, unknown>; error?: string } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
          method: SURFACE_CONTROL_METHODS.browserDiagnostics,
          params,
          respond: (value: typeof response) => { response = value; },
        } }));
      });
      await flush();
      return response;
    };
    const answer = await control({ provider: 'agent-browser', surface: id });
    expect(answer).toMatchObject({ ok: true, result: {
      surfaceId: id, provider: 'agent-browser', session: 'diag-session',
      webview: expect.anything(),
      host: { views: [{ upstream: 'open' }] },
    } });
    expect(await control({ provider: 'playwright', surface: id })).toMatchObject({ ok: false, error: expect.stringContaining(`dor agent-browser --surface ${id}`) });
    expect(await control({ provider: 'agent-browser', surface: 'surface:a' })).toMatchObject({ ok: false, error: expect.stringContaining('has no browser') });

    // A raw --session finds the bound Surface minimized, as --key and --surface do.
    await act(async () => { container.querySelector<HTMLElement>(`[data-lath-leaf="${id}"] [aria-label="Minimize"]`)!.click(); });
    await flush();
    expect(container.querySelector(`[data-door-id="${id}"]`)).not.toBeNull();
    expect(await control({ provider: 'agent-browser', session: 'diag-session' })).toMatchObject({ ok: true, result: { surfaceId: id } });
  });

  // The control socket is a wire protocol, not the CLI: `dor iframe` validates
  // its argument, but anything holding the control token reaches this method
  // directly — and on a host with no iframe proxy the value becomes a raw
  // `<iframe src>`, where `javascript:` runs in the app's own origin.
  it('refuses a surface.iframe url that is not http(s)', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();

    for (const url of ['javascript:alert(1)', 'data:text/html,<script>1</script>', 'file:///etc/passwd', 'vscode-webview://x/']) {
      let response: { ok: boolean; error?: string } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.iframe,
            params: { url },
            respond: (r: typeof response) => { response = r; },
          },
        }));
      });
      await flush();
      expect(response).toEqual({ ok: false, error: 'url must be an http:// or https:// URL' });
    }
  });

  it('replaces an untouched terminal with a new iframe Surface', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockImplementation((id) => id === 'surface:a');

    try {
      let response: {
        ok: boolean;
        error?: string;
        result?: { status: string; surfaceId: string };
      } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.iframe,
            params: { url: 'http://localhost:5173/' },
            respond: (r: typeof response) => { response = r; },
          },
        }));
      });
      await flush();

      expect(response?.ok).toBe(true);
      expect(response?.error).toBeUndefined();
      expect(response?.result?.status).toBe('replaced');
      expect(response?.result).toMatchObject({ surfaceId: 'surface:1' });
      const newId = response!.result!.surfaceId;

      let listed: { result?: { surfaces: Array<{ id: string }> } } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.list,
            params: {},
            respond: (r: typeof listed) => { listed = r; },
          },
        }));
      });
      await flush();
      expect(listed?.result?.surfaces.map((surface) => surface.id)).toEqual([newId]);
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('places an iframe from a minimized caller beside the focused Surface', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />);
    });
    await flush();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-lath-leaf="surface:a"] [aria-label="Minimize"]')!.click();
    });
    await flush();

    let response: { ok: boolean; error?: string; result?: { status: string } } | undefined;
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: {
          method: SURFACE_CONTROL_METHODS.iframe,
          params: { url: 'http://localhost:5173/' },
          surfaceId: 'surface:a',
          respond: (r: typeof response) => { response = r; },
        },
      }));
    });
    await flush();

    expect(response?.error).toBeUndefined();
    expect(response?.ok).toBe(true);
    expect(container.querySelector('[data-lath-leaf="surface:b"]')).not.toBeNull();
  });

  it('validates a dor await and parks it on the host alert manager', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:1']} initialMode="command" />);
    });
    await flush();

    // These hand-built events carry no `signal`, like every other control request
    // in this file — the await handler has to tolerate that.
    type AwaitResult = { ok: boolean; error?: string; result?: Record<string, unknown> };
    const request = (params: Record<string, unknown>): Promise<AwaitResult> => new Promise((resolve) => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: {
          method: SURFACE_CONTROL_METHODS.await,
          params,
          respond: (r: AwaitResult) => resolve(r),
        },
      }));
    });

    // The wake condition and the ceiling are both rejected before anything parks.
    let invalidUntil: AwaitResult | undefined;
    await act(async () => { invalidUntil = await request({ surface: 'surface:1', until: 'soon', timeoutMs: 5 }); });
    expect(invalidUntil).toEqual({ ok: false, error: "invalid await condition 'soon'" });

    const ceilingError = 'timeoutMs must be a positive number no greater than 86400000';

    let noCeiling: AwaitResult | undefined;
    await act(async () => { noCeiling = await request({ surface: 'surface:1', until: 'rest' }); });
    expect(noCeiling).toEqual({ ok: false, error: ceilingError });

    // Above the 24h cap the ceiling would overflow `setTimeout`'s signed 32-bit
    // delay and fire at once, so it is refused rather than silently instant.
    let hugeCeiling: AwaitResult | undefined;
    await act(async () => { hugeCeiling = await request({ surface: 'surface:1', until: 'rest', timeoutMs: 3_000_000_000 }); });
    expect(hugeCeiling).toEqual({ ok: false, error: ceilingError });

    // A real park against the fake adapter's AlertManager. Nothing is running, so
    // the 5ms ceiling beats the 2s grace window and the host reports `timeout` —
    // with its own measurement of the wait, which the handler passes through.
    let timedOut: AwaitResult | undefined;
    await act(async () => { timedOut = await request({ surface: 'surface:1', until: 'rest', timeoutMs: 5 }); });
    expect(timedOut?.ok).toBe(true);
    expect(timedOut?.result).toMatchObject({
      outcome: 'timeout',
    });
    expect(timedOut?.result?.cause).toBeUndefined();
    expect(typeof timedOut?.result?.waitedMs).toBe('number');
  });

  it('never parks a dor await whose client already hung up', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:1']} initialMode="command" />);
    });
    await flush();
    const park = vi.spyOn(fake, 'alertAwait');
    const respond = vi.fn();
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
        method: SURFACE_CONTROL_METHODS.await,
        params: { surface: 'surface:1', until: 'rest', timeoutMs: 60_000 },
        signal: AbortSignal.abort(),
        respond,
      } }));
    });
    expect(park).not.toHaveBeenCalled();
    expect(respond).toHaveBeenCalledWith({ ok: false, error: "await on 'surface:1' was cancelled" });
  });

  it('names the missing terminal when dor kill --confirm-if-read targets a browser', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();
    const surfaceId = (await dispatchIframe('http://localhost:5173/')).id;
    let response: { ok: boolean; error?: string } | undefined;
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
        method: SURFACE_CONTROL_METHODS.kill,
        params: { surface: surfaceId, confirmation: { mode: 'if-read', text: 'localhost' } },
        respond: (r: typeof response) => { response = r; },
      } }));
    });
    expect(response).toEqual({ ok: false, error: `surface '${surfaceId}' has no terminal to read (kind: browser); use --confirm-dangerously` });
    expect(container.querySelector(`[data-lath-leaf="${surfaceId}"]`)).not.toBeNull();
  });

  it('parks a minimized browser surface so its DOM survives, and unparks it on kill', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockImplementation((id) => id === 'surface:a');

    try {
      const surfaceId = (await dispatchIframe('http://localhost:5173/')).id;
      const leaf0 = container.querySelector(`[data-lath-leaf="${surfaceId}"]`);
      expect(leaf0).toBeTruthy();

      const minimize = leaf0!.querySelector<HTMLElement>('[aria-label="Minimize"]');
      expect(minimize).toBeTruthy();
      await act(async () => { minimize!.click(); });
      await flush();

      // Minimized, but NOT unmounted: the same node stays in place with its document
      // (an <iframe>'s state) intact, which is the whole reason browser Surfaces park
      // instead of being removed (docs/specs/tiling-engine.md → "Parked leaves").
      const parked = container.querySelector(`[data-lath-leaf="${surfaceId}"]`);
      expect(parked).toBe(leaf0);
      expect((parked as HTMLElement).dataset.lathParked).toBe('');
      // It is a door now, so it is not a visible pane.
      expect(container.querySelectorAll('[data-lath-leaf]:not([data-lath-parked])').length).toBe(1);
      const door = container.querySelector<HTMLElement>(`[data-door-id="${surfaceId}"]`);
      expect(door?.textContent).toContain('localhost:5173');
      expect(door?.textContent).not.toContain('<idle>');
      expect(door?.querySelector('[data-browser-display-mode="iframe"]')).not.toBeNull();

      // Killing the door releases the Surface for real — the parked DOM goes with it.
      expect((await dispatchKill(surfaceId))?.ok).toBe(true);
      expect(container.querySelector(`[data-lath-leaf="${surfaceId}"]`)).toBeNull();
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('never selects a parked browser surface whose page takes focus', async () => {
    const onEvent = vi.fn();
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" onEvent={onEvent} />);
    });
    await flush();
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockImplementation((id) => id === 'surface:a');

    try {
      const surfaceId = (await dispatchIframe('http://localhost:5173/')).id;
      const leaf = container.querySelector<HTMLElement>(`[data-lath-leaf="${surfaceId}"]`)!;
      await act(async () => { leaf.querySelector<HTMLElement>('[aria-label="Minimize"]')!.click(); });
      await flush();
      expect(leaf.dataset.lathParked).toBe('');
      onEvent.mockClear();

      await act(async () => {
        leaf.querySelector('iframe')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      });
      const selectedParked = onEvent.mock.calls.some(([event]) => event.type === 'selectionChange' && event.id === surfaceId);
      expect(selectedParked).toBe(false);
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it.each(['passthrough', 'command'] as const)('takes the keyboard back from a parked page that focuses itself, in %s', async (mode) => {
    await act(async () => { root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />); });
    await flush();
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    const focus = vi.spyOn(terminalRegistry, 'focusSession');
    try {
      const surfaceId = (await dispatchIframe('http://localhost:5173/')).id;
      const leaf = container.querySelector<HTMLElement>(`[data-lath-leaf="${surfaceId}"]`)!;
      await act(async () => { leaf.querySelector<HTMLElement>('[aria-label="Minimize"]')!.click(); });
      await flush();
      expect(leaf.dataset.lathParked).toBe('');
      // Minimizing leaves command mode on the Door; a click on the terminal enters passthrough.
      if (mode === 'passthrough') {
        await act(async () => { container.querySelector('[data-session-id="surface:a"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
        await flushFrame();
      }
      focus.mockClear();

      const frame = leaf.querySelector('iframe')!;
      frame.focus();
      await act(async () => { window.dispatchEvent(new FocusEvent('blur')); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(document.activeElement).toBe(document.body);
      await flushFrame();
      expect(focus.mock.calls.some(([id, focused]) => id === 'surface:a' && focused)).toBe(mode === 'passthrough');
    } finally {
      focus.mockRestore();
      untouchedSpy.mockRestore();
    }
  });

  it('leaves a restored page the focus its restore gave it', async () => {
    await act(async () => { root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />); });
    await flush();
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    try {
      const surfaceId = (await dispatchIframe('http://localhost:5173/')).id;
      const leaf = container.querySelector<HTMLElement>(`[data-lath-leaf="${surfaceId}"]`)!;
      await act(async () => { leaf.querySelector<HTMLElement>('[aria-label="Minimize"]')!.click(); });
      await flush();
      await act(async () => { container.querySelector<HTMLElement>(`[data-door-id="${surfaceId}"] button`)!.click(); });
      await flushFrame();
      expect(leaf.hasAttribute('data-lath-parked')).toBe(false);
      const frame = leaf.querySelector('iframe')!;
      expect(document.activeElement).toBe(frame);
      await act(async () => { window.dispatchEvent(new FocusEvent('blur')); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
      expect(document.activeElement).toBe(frame);
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it.each(['playwright', 'agent-browser'] as const)('never binds a %s key to a session a Surface in another Workspace still holds', async (provider) => {
    const { requests } = hostBrowsers({ attach: async () => ({ ok: true, stream: 4555 }) });
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    const disposers: Array<() => void> = [];
    try {
      await act(async () => { root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />); });
      await flush();
      const control = async (method: string, params: Record<string, unknown>) => {
        let response: { ok: boolean; result?: { binding?: { session: string }; surfaceId?: string } } | undefined;
        await act(async () => {
          window.dispatchEvent(new CustomEvent('dormouse:control-request', {
            detail: { method, params, surfaceId: 'surface:a', respond: (r: typeof response) => { response = r; } },
          }));
        });
        await flush();
        return response;
      };
      // `dor --key foo open` binds a pane here…
      const first = (await control(SURFACE_CONTROL_METHODS.resolveBrowser, { provider, key: 'foo', proposed: { cwd: '/project' } }))?.result?.binding;
      const bound = await control(SURFACE_CONTROL_METHODS.browser, { provider, key: 'foo', session: first!.session, cwd: '/project' });
      expect(bound?.ok).toBe(true);
      // …which moves to another Workspace, still bound to that session.
      expect((await dispatchKill(bound!.result!.surfaceId!))?.ok).toBe(true);
      disposers.push(registerWallHandle(stubWallHandle('ws-elsewhere', {
        browserSessions: (asked) => (asked === provider ? [first!.session] : []),
      })));

      // The same command here opens a browser of its own, so neither pane's
      // close ends the other's.
      const again = (await control(SURFACE_CONTROL_METHODS.resolveBrowser, { provider, key: 'foo', proposed: { cwd: '/project' } }))?.result?.binding;
      expect(again?.session).toBe(`${first!.session}_2`);
      expect(requests('attach')).toHaveLength(1);
    } finally {
      disposers.forEach((dispose) => dispose());
      untouchedSpy.mockRestore();
    }
  });

  it('keeps a Playwright key on its session when no viewer can attach to the browser it opened', async () => {
    const { requests } = hostBrowsers({
      attach: async () => ({ ok: false, error: 'Dormouse currently views Chromium Playwright sessions only. The native CLI command still ran.' }),
    });
    await act(async () => { root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />); });
    await flush();
    const control = async (method: string, params: Record<string, unknown>) => {
      let response: { ok: boolean; result?: { binding?: { session: string; cwd?: string } | null } } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: { method, params, surfaceId: 'surface:a', respond: (r: typeof response) => { response = r; } },
        }));
      });
      await flush();
      return response;
    };
    // `dor playwright --key app open --browser=firefox :5173`: resolve, run natively, bind.
    const first = (await control(SURFACE_CONTROL_METHODS.resolveBrowser, { provider: 'playwright', key: 'app', proposed: { cwd: '/project' } }))?.result?.binding;
    expect(first).toMatchObject({ cwd: '/project' });
    expect((await control(SURFACE_CONTROL_METHODS.browser, { provider: 'playwright', key: 'app', session: first!.session, cwd: '/project' }))?.ok).toBe(false);
    expect(requests('attach')).toEqual([{ provider: 'playwright', binding: { session: first!.session, cwd: '/project' }, op: 'attach' }]);

    // Past the two minutes an unbound first launch is held for.
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 10 * 60_000);
    try {
      const later = (await control(SURFACE_CONTROL_METHODS.resolveBrowser, { provider: 'playwright', key: 'app', proposed: { cwd: '/elsewhere' } }))?.result?.binding;
      expect(later).toEqual(first);
    } finally {
      clock.mockRestore();
    }
  });

  async function openPortContext() {
    // The mocked TerminalPane registers no terminal, so a real aux terminal would
    // report its parent closed — an alert the context shows ahead of a port error.
    vi.spyOn(auxTerminals, 'openAux').mockResolvedValue({ id: 'surface:context-aux', parentId: 'surface:a' });
    if (!fake.hasPty('surface:a')) fake.spawnPty('surface:a');
    fake.setOpenPorts('surface:a', [{ protocol: 'tcp', family: 'IPv4', address: '127.0.0.1', port: 5173, pid: 100, processName: 'vite' }]);
    await act(async () => {
      container.querySelector<HTMLElement>('[data-pane-header-for="surface:a"]')!.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, clientX: 10, clientY: 10,
      }));
    });
    await flush();
  }
  const contextButton = (label: string) => document.querySelector<HTMLButtonElement>(`[data-terminal-context] button[aria-label="${label}"]`)!;
  /** Chooses `label` from the port row's list. */
  const launchPort = async (label: string) => {
    await act(async () => contextButton('Open in…').click());
    await act(async () => contextButton(label).click());
  };

  it('launches a port browser with no directory, whatever the terminal reports', async () => {
    const { requests } = hostBrowsers({ launch: async () => ({ ok: true, session: 'port', stream: 1 }) });
    await act(async () => { root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />); });
    await flush();
    resetTerminalPaneState('surface:a', { cwd: { path: '/reported', pathKind: 'posix', isRemote: false, source: 'osc7', updatedAt: 0 } });
    await openPortContext();
    await launchPort('Open in agent-browser screencast');
    await flush();
    expect(requests('launch')).toHaveLength(1);
    expect(requests('launch')[0].binding).not.toHaveProperty('cwd');
    resetTerminalPaneState('surface:a');
  });

  it('opens a port in a pane webview, and navigates that one to the port when asked again', async () => {
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    const pane = installPaneWebview(fake);
    try {
      await act(async () => { root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />); });
      await flush();
      await openPortContext();
      await launchPort('Open in native webview');
      await flush();
      expect(leafCount()).toBe(2);
      const [, id, url] = pane.of('open').at(-1)!;
      expect(url).toBe('http://127.0.0.1:5173/');

      await openPortContext();
      await launchPort('Open in native webview');
      await flush();
      expect(leafCount()).toBe(2);
      expect(pane.of('open')).toHaveLength(1);
      expect(pane.of('navigate')).toEqual([['navigate', id, 'http://127.0.0.1:5173/']]);
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('reveals a restored context-port browser instead of opening a second', async () => {
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    const { requests } = hostBrowsers({ launch: async () => ({ ok: true, session: 'second', stream: 1 }) });
    try {
      // The key a pre-Playwright build persisted for this port's agent-browser pane.
      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" initialDoors={[{
          id: 'surface:restored-ab', title: 'localhost:5173', component: 'browser', tabComponent: 'surface',
          params: { surfaceType: 'browser', renderMode: 'agent-browser-screencast', session: 'restored', url: 'http://localhost:5173/', contextPortKey: 'surface:a:5173:agent' },
        }]} />);
      });
      await flush();
      await openPortContext();
      await launchPort('Open in agent-browser screencast');
      await flush();

      expect(requests('launch')).toEqual([]);
      expect(container.querySelector('[data-lath-leaf="surface:restored-ab"]')).not.toBeNull();
      expect(leafCount()).toBe(2);
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('pops out a reused context-port browser at the port, never navigating into the relaunch', async () => {
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    // A relaunch of the named session hangs; a mint answers at once.
    const { browser, requests } = hostBrowsers({
      launch: (request) => request.binding.session ? new Promise<never>(() => {}) : Promise.resolve({ ok: true, session: 'second', stream: 1 }),
      attach: async () => ({ ok: true, stream: 4321 }),
    });
    try {
      // The port's browser, navigated away from the port's page since.
      await act(async () => {
        root.render(<Wall initialMode="command" restoredLathLayout={{
          version: 1,
          tree: { root: { kind: 'split', dir: 'row', children: [
            { node: { kind: 'leaf', id: 'surface:a' }, weight: 0.5 },
            { node: { kind: 'leaf', id: 'surface:port-ab' }, weight: 0.5 },
          ] } },
          leafMeta: {
            'surface:a': { component: 'terminal', tabComponent: 'terminal', title: 'shell' },
            'surface:port-ab': { component: 'browser', tabComponent: 'surface', title: 'localhost:5173', params: {
              surfaceType: 'browser', renderMode: 'agent-browser-screencast', session: 'restored', url: 'http://localhost:5173/elsewhere', contextPortKey: 'surface:a:5173:agent',
            } },
          },
        }} />);
      });
      await flush();
      await openPortContext();
      browser.mockClear();
      await launchPort('Open in agent-browser popout');
      await flush();

      // One relaunch, at the port — not at the page it was on, with the port's
      // `open` queued behind it.
      expect(leafCount()).toBe(2);
      expect(requests('launch')).toEqual([{
        provider: 'agent-browser', binding: { session: 'restored' }, op: 'launch', url: 'http://127.0.0.1:5173/', headed: true,
      }]);
      expect(requests('navigate')).toEqual([]);
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('pops out a restored context-port Door at the port', async () => {
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    // A relaunch of the named session hangs; a mint answers at once.
    const { requests } = hostBrowsers({
      launch: (request) => request.binding.session ? new Promise<never>(() => {}) : Promise.resolve({ ok: true, session: 'second', stream: 1 }),
      attach: async () => ({ ok: true, stream: 4321 }),
    });
    try {
      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" initialDoors={[{
          id: 'surface:restored-ab', title: 'localhost:5173', component: 'browser', tabComponent: 'surface',
          params: { surfaceType: 'browser', renderMode: 'agent-browser-screencast', session: 'restored', url: 'http://localhost:5173/elsewhere', contextPortKey: 'surface:a:5173:agent' },
        }]} />);
      });
      await flush();
      await openPortContext();
      await launchPort('Open in agent-browser popout');
      await flush();

      expect(requests('launch')).toEqual([{
        provider: 'agent-browser', binding: { session: 'restored' }, op: 'launch', url: 'http://127.0.0.1:5173/', headed: true,
      }]);
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('names Playwright when a context-menu Playwright launch fails', async () => {
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    // A launch the host answers without a session or a reason of its own.
    const { browser } = hostBrowsers({
      launch: async (request) => request.provider === 'playwright' ? { ok: false } : { ok: true, session: 'ab', stream: 1 },
    });
    try {
      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
      });
      await flush();
      await openPortContext();
      await launchPort('Open in playwright screencast');
      await flush();

      expect(browser).toHaveBeenCalledWith(expect.objectContaining({ provider: 'playwright', op: 'launch', url: 'http://127.0.0.1:5173/' }));
      expect(document.querySelector('[data-terminal-context] [role="alert"]')?.textContent).toBe('Could not open playwright');
      // No pane is created for a failed startup.
      expect(leafCount()).toBe(1);
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it.each([
    ['agent-browser', 'screencast'], ['agent-browser', 'popout'], ['playwright', 'screencast'], ['playwright', 'popout'],
  ] as const)('defers %s %s port placement until startup succeeds', async (provider, presentation) => {
    const launch = Promise.withResolvers<BrowserResult>();
    const { requests } = hostBrowsers({ launch: () => launch.promise });
    const events = vi.fn();
    await act(async () => { root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" onEvent={events} />); });
    await flush();
    await openPortContext();
    const button = contextButton('Open in…');
    events.mockClear();
    await act(async () => { button.focus(); button.click(); });
    await act(async () => contextButton(`Open in ${provider} ${presentation}`).click());
    await flush();
    expect(button.textContent).toContain('opening…');
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(document.activeElement).toBe(button);
    expect(leafCount()).toBe(1);
    expect(container.querySelectorAll('[data-door-id]')).toHaveLength(0);
    expect(events).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'split' }));
    await act(async () => button.click());
    expect(requests('launch')).toHaveLength(1);
    expect(requests('launch')[0]).toMatchObject({ provider, headed: presentation === 'popout' });
    await act(async () => launch.resolve({ ok: true, session: `${provider}-${presentation}`, stream: 4321 }));
    await flush();
    expect(leafCount()).toBe(2);
    expect(events.mock.calls.filter(([event]) => event.type === 'split')).toHaveLength(1);
    expect(requests('launch')).toHaveLength(1);
    expect(requests('navigate')).toHaveLength(0);
    const browser = Array.from(container.querySelectorAll<HTMLElement>('[data-lath-leaf]')).find(leaf => leaf.dataset.lathLeaf !== 'surface:a')!;
    expect(getAgentBrowserSurfaceController(browser.dataset.lathLeaf!)?.snapshot().phase).toBe('live');
  });

  it.each(['agent-browser', 'playwright'] as const)('keeps a failed %s launch in context without any split, and retries', async provider => {
    const launch = Promise.withResolvers<BrowserResult>();
    const { requests } = hostBrowsers({ launch: () => launch.promise });
    const events = vi.fn();
    await act(async () => { root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" onEvent={events} />); });
    await flush();
    await openPortContext();
    const button = contextButton('Open in…');
    events.mockClear();
    await act(async () => { button.focus(); button.click(); });
    await act(async () => contextButton(`Open in ${provider} screencast`).click());
    await flush();
    expect(leafCount()).toBe(1);
    await act(async () => launch.resolve({ ok: false, error: 'binary not found' }));
    await flush();
    expect(leafCount()).toBe(1);
    expect(events).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'split' }));
    expect(document.activeElement).toBe(button);
    expect(document.querySelector('[data-context-diagnostic]')?.textContent).toBe('binary not found');
    expect(button.hasAttribute('aria-busy')).toBe(false);
    await launchPort(`Open in ${provider} screencast`);
    await flush();
    expect(requests('launch')).toHaveLength(2);
  });

  it.each(['dismiss', 'minimize', 'kill', 'closeWorkspace', 'deactivate', 'unmount'] as const)('cancels pending placement on %s and closes a late browser', async action => {
    const launch = Promise.withResolvers<BrowserResult>();
    const { requests } = hostBrowsers({ launch: () => launch.promise });
    const events = vi.fn();
    await act(async () => { root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" onEvent={events} />); });
    await flush();
    await openPortContext();
    await launchPort('Open in agent-browser screencast');
    await flush();
    events.mockClear();
    await act(async () => {
      if (action === 'dismiss') contextButton('Close terminal context').click();
      else if (action === 'minimize') container.querySelector<HTMLButtonElement>('[data-lath-leaf="surface:a"] [aria-label="Minimize"]')!.click();
      else if (action === 'kill') await dispatchKill('surface:a');
      else if (action === 'closeWorkspace') await getWallHandle(DEFAULT_WORKSPACE_ID)!.closeAll();
      else if (action === 'deactivate') root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" onEvent={events} active={false} />);
      else root.render(null);
    });
    await flush();
    await act(async () => launch.resolve({ ok: true, session: 'late-browser', stream: 4321 }));
    await flush();
    expect(events).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'split' }));
    expect(requests('close')).toEqual([expect.objectContaining({ binding: { session: 'late-browser' } })]);
  });

  it('routes diagnostic DOM copy through the Wall without sending terminal input', async () => {
    hostBrowsers({ launch: async () => ({ ok: false, error: 'agent-browser binary not found' }) });
    await act(async () => { root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />); });
    await flush();
    await openPortContext();
    await launchPort('Open in agent-browser screencast');
    await flush();
    const diagnostic = document.querySelector<HTMLElement>('[data-context-diagnostic]')!;
    const write = vi.fn(async () => {});
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: write } });
    const input = vi.spyOn(fake, 'writePty');
    try {
      diagnostic.focus();
      const range = document.createRange();
      range.selectNodeContents(diagnostic);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      expect(document.activeElement).toBe(diagnostic);
      expect(window.getSelection()!.toString()).toBe('agent-browser binary not found');
      const key = new KeyboardEvent('keydown', { key: 'c', metaKey: IS_MAC, ctrlKey: !IS_MAC, bubbles: true, cancelable: true });
      await act(async () => diagnostic.dispatchEvent(key));
      expect(key.defaultPrevented).toBe(true);
      expect(write).toHaveBeenCalledExactlyOnceWith('agent-browser binary not found');
      expect(input).not.toHaveBeenCalled();
    } finally {
      window.getSelection()!.removeAllRanges();
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('ignores an old launch after the context is closed and reopened', async () => {
    const old = Promise.withResolvers<BrowserResult>();
    const fresh = Promise.withResolvers<BrowserResult>();
    let attempts = 0;
    const { requests } = hostBrowsers({ launch: () => ++attempts === 1 ? old.promise : fresh.promise });
    await act(async () => { root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />); });
    await flush();
    await openPortContext();
    await launchPort('Open in agent-browser screencast');
    await flush();
    await act(async () => contextButton('Close terminal context').click());
    await openPortContext();
    await launchPort('Open in agent-browser screencast');
    await flush();
    expect(requests('launch')).toHaveLength(2);
    await act(async () => old.resolve({ ok: true, session: 'old', stream: 4321 }));
    await flush();
    expect(leafCount()).toBe(1);
    expect(contextButton('Open in…').getAttribute('aria-busy')).toBe('true');
    await act(async () => fresh.resolve({ ok: true, session: 'fresh', stream: 4321 }));
    await flush();
    expect(leafCount()).toBe(2);
    expect(requests('close')).toEqual([expect.objectContaining({ binding: { session: 'old' } })]);
  });

  it('reuses and closes a parked browser that gains its session after minimization', async () => {
    const defaultSession = sessionForKey('default');
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    let resolveOpen!: (result: { ok: boolean; session: string; stream: number }) => void;
    const openResult = new Promise<{ ok: boolean; session: string; stream: number }>((resolve) => {
      resolveOpen = resolve;
    });
    const { requests } = hostBrowsers({
      launch: () => openResult,
      attach: async () => ({ ok: true, stream: 4321 }),
    });

    try {
      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
      });
      await flush();
      if (!fake.hasPty('surface:a')) fake.spawnPty('surface:a');
      fake.setOpenPorts('surface:a', [{
        protocol: 'tcp',
        family: 'IPv4',
        address: '127.0.0.1',
        port: 5173,
        pid: 100,
        processName: 'vite',
      }]);

      // Renderer swaps still create their replacement before launch. Exercise
      // parking during startup through that entry point, not context Connect.
      const iframe = await dispatchIframe('http://localhost:5173/');
      await act(async () => { getAgentBrowserScreenController(iframe.id)?.actions.setRenderMode?.('agent-browser-screencast'); });
      await flush();

      const browserLeaf = Array.from(container.querySelectorAll<HTMLElement>('[data-lath-leaf]'))
        .find((leaf) => leaf.dataset.lathLeaf !== 'surface:a')!;
      const browserId = browserLeaf.dataset.lathLeaf!;
      await act(async () => {
        browserLeaf.querySelector<HTMLButtonElement>('[aria-label="Minimize"]')!.click();
      });
      await flush();
      expect(container.querySelector(`[data-lath-leaf="${browserId}"]`)?.hasAttribute('data-lath-parked')).toBe(true);
      // What the focus watch of whichever Wall holds the keyboard asks.
      expect(getWallHandle(DEFAULT_WORKSPACE_ID)!.parksSurface(browserId)).toBe(true);
      expect(getWallHandle(DEFAULT_WORKSPACE_ID)!.parksSurface('surface:a')).toBe(false);

      // Until the boot names it, `dor agent-browser --surface` has nothing to drive.
      expect(await dispatchResolveBrowser(browserId)).toEqual({
        ok: false,
        error: `surface '${browserId}' has no agent-browser session yet`,
      });

      // Boot completion writes `session` only to live parked metadata. The Door
      // record is intentionally still the session-less minimize-time snapshot.
      await act(async () => {
        resolveOpen({ ok: true, session: defaultSession, stream: 4321 });
        await openResult;
      });
      await flush();

      let reused: { ok: boolean; result?: { status: string; surfaceId: string } } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.browser,
            params: { provider: 'agent-browser', session: defaultSession, surface: 'surface:a' },
            respond: (r: typeof reused) => { reused = r; },
          },
        }));
      });
      await flush();
      expect(reused).toMatchObject({ ok: true, result: { status: 'existing', surfaceId: browserId } });
      expect(container.querySelectorAll('[data-door-id]')).toHaveLength(1);

      expect((await dispatchKill(browserId))?.ok).toBe(true);
      expect(requests('close')).toContainEqual({ provider: 'agent-browser', binding: { session: defaultSession }, op: 'close' });
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  /** docs/specs/glossary.md -> "Invariants" I10: a render swap changes the renderer, never the Surface. */
  const abPaneLayout = {
    version: 1 as const,
    tree: { root: { kind: 'leaf' as const, id: 'surface:ab-pane' } },
    leafMeta: {
      'surface:ab-pane': { component: 'browser', tabComponent: 'surface', title: 'localhost:5173', params: {
        surfaceType: 'browser', renderMode: 'agent-browser-screencast', session: 'ab-live', url: 'http://localhost:5173/',
      } },
    },
  };
  const leafIds = () => Array.from(container.querySelectorAll<HTMLElement>('[data-lath-leaf]')).map((leaf) => leaf.dataset.lathLeaf!);

  it('keeps the Surface id and its TODO across an agent-browser → iframe swap', async () => {
    const { requests } = hostBrowsers();
    await act(async () => root.render(<Wall restoredLathLayout={abPaneLayout} initialMode="command" />));
    await flush();
    await act(async () => { terminalRegistry.toggleSessionTodo('surface:ab-pane'); });

    await act(async () => { getAgentBrowserScreenController('surface:ab-pane')?.actions.setRenderMode?.('iframe'); });
    await flush();

    expect(leafIds()).toEqual(['surface:ab-pane']);
    expect(getAgentBrowserScreenController('surface:ab-pane')?.snapshot().renderMode).toBe('iframe');
    expect(terminalRegistry.getActivitySnapshot().get('surface:ab-pane')?.todo).toBe(true);
    // The old renderer's browser and controller went with the swap.
    expect(requests('close')).toContainEqual(expect.objectContaining({ provider: 'agent-browser', binding: { session: 'ab-live' } }));
    expect(getAgentBrowserSurfaceController('surface:ab-pane')).toBeNull();
  });

  it('keeps the Surface id across a provider swap and launches the new provider under it', async () => {
    const { requests } = hostBrowsers({
      launch: async (request) => ({ ok: true, session: request.provider === 'playwright' ? 'pw-1' : 'ab-relaunch', stream: 4321 }),
    });
    await act(async () => root.render(<Wall restoredLathLayout={abPaneLayout} initialMode="command" />));
    await flush();

    await act(async () => { getAgentBrowserScreenController('surface:ab-pane')?.actions.setRenderMode?.('playwright-screencast'); });
    await flush();

    expect(leafIds()).toEqual(['surface:ab-pane']);
    expect(getAgentBrowserSurfaceController('surface:ab-pane')?.provider).toBe('playwright');
    expect(requests('launch')).toEqual([expect.objectContaining({ provider: 'playwright', url: 'http://localhost:5173/' })]);
    expect(requests('close')).toContainEqual(expect.objectContaining({ provider: 'agent-browser', binding: { session: 'ab-live' } }));
    // `dor` addresses the swapped Surface by the ref it always had.
    expect(await dispatchResolveBrowser('surface:ab-pane', 'playwright')).toMatchObject({ ok: true, result: { binding: { session: 'pw-1' } } });
  });

  const tabbedLayout = {
    ...abPaneLayout,
    leafMeta: { 'surface:ab-pane': { ...abPaneLayout.leafMeta['surface:ab-pane'], params: {
      ...abPaneLayout.leafMeta['surface:ab-pane'].params, url: 'https://b.example/', tabs: ['https://a.example/', 'https://b.example/', 'https://c.example/'], activeTab: 1,
    } } },
  };
  const minimizedTabCount = async () => {
    await act(async () => { container.querySelector<HTMLElement>('[data-lath-leaf="surface:ab-pane"] [aria-label="Minimize"]')!.click(); });
    await flush();
    const door = container.querySelector('[data-door-id="surface:ab-pane"]');
    expect(door).not.toBeNull();
    return door!.querySelector('[data-door-tab-count]')?.textContent ?? null;
  };

  it('carries every tab across a provider swap, which its minimized Door counts', async () => {
    hostBrowsers({ launch: async (request) => ({ ok: true, session: request.provider === 'playwright' ? 'pw-1' : 'ab-relaunch', stream: 4321 }) });
    await act(async () => root.render(<Wall restoredLathLayout={tabbedLayout} initialMode="command" />));
    await flush();

    await act(async () => { getAgentBrowserScreenController('surface:ab-pane')?.actions.setRenderMode?.('playwright-screencast'); });
    await flush();
    expect(getAgentBrowserScreenController('surface:ab-pane')?.snapshot().renderMode).toBe('playwright-screencast');
    expect(await minimizedTabCount()).toBe('3');
  });

  it('keeps one page across a swap to the iframe, whose Door counts no tabs', async () => {
    hostBrowsers();
    await act(async () => root.render(<Wall restoredLathLayout={tabbedLayout} initialMode="command" />));
    await flush();
    await act(async () => { getAgentBrowserScreenController('surface:ab-pane')?.actions.setRenderMode?.('iframe'); });
    await flush();
    expect(container.querySelector<HTMLIFrameElement>('[data-lath-leaf="surface:ab-pane"] iframe')).not.toBeNull();
    expect(await minimizedTabCount()).toBeNull();
  });

  const webviewLayout = (renderMode: string, url = 'https://example.com/') => ({
    version: 1 as const,
    tree: { root: { kind: 'leaf' as const, id: 'surface:web' } },
    leafMeta: {
      'surface:web': { component: 'browser', tabComponent: 'surface', title: 'example.com', params: { surfaceType: 'browser', renderMode, url } },
    },
  });
  const swapWeb = async (mode: RenderMode) => {
    await act(async () => { getAgentBrowserScreenController('surface:web')?.actions.setRenderMode?.(mode); });
    await flush();
  };

  it('swaps an iframe to the webview at its page and back, destroying the view only on the way out', async () => {
    const pane = installPaneWebview(fake);
    await act(async () => root.render(<Wall restoredLathLayout={webviewLayout('iframe', 'http://localhost:5173/')} initialMode="command" />));
    await flush();

    await swapWeb('webview');
    expect(leafIds()).toEqual(['surface:web']);
    expect(container.querySelector('iframe')).toBeNull();
    expect(pane.of('open').at(-1)).toEqual(['open', 'surface:web#1', 'http://localhost:5173/']);
    expect(pane.of('close')).toEqual([]);

    await swapWeb('iframe');
    expect(container.querySelector('iframe')).not.toBeNull();
    expect(pane.of('close')).toEqual([['close', 'surface:web#1']]);
  });

  it('destroys a pane webview on a swap to an automated browser', async () => {
    const { requests } = hostBrowsers({ launch: async () => ({ ok: true, session: 'ab-1', stream: 4321 }) });
    const pane = installPaneWebview(fake);
    await act(async () => root.render(<Wall restoredLathLayout={webviewLayout('webview')} initialMode="command" />));
    await flush();

    await swapWeb('agent-browser-screencast');
    expect(pane.of('close')).toEqual([['close', 'surface:web#1']]);
    expect(requests('launch')).toEqual([expect.objectContaining({ url: 'https://example.com/' })]);
  });

  it('opens a browser Surface\'s context from its header and `?`, never `!`, and changes its display there', async () => {
    const pane = installPaneWebview(fake);
    await act(async () => root.render(<Wall restoredLathLayout={webviewLayout('webview', 'http://localhost:5173/')} initialMode="command" />));
    await flush();
    const context = () => container.querySelector<HTMLElement>('[data-terminal-context]');
    const key = (name: string, target: EventTarget = window) => act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })); });

    await key('!');
    await flush();
    expect(context()).toBeNull();
    await key('?');
    await flush();
    expect(context()!.dataset.contextKind).toBe('browser');
    expect(context()!.textContent).toContain('[s]');
    await key('Escape', context()!);
    await flush();
    await flushFrame();
    expect(context()).toBeNull();

    act(() => container.querySelector('[data-pane-header-for="surface:web"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
    await flush();
    expect(context()!.dataset.contextKind).toBe('browser');
    expect(context()!.textContent).toContain('[s]');
    await act(async () => context()!.querySelector<HTMLButtonElement>('[aria-label="Switch where this page shows"]')!.click());
    await act(async () => context()!.querySelector<HTMLButtonElement>('[aria-label="Open in iframe embed"]')!.click());
    await flush();
    await flushFrame();
    expect(getAgentBrowserScreenController('surface:web')?.snapshot().renderMode).toBe('iframe');
    expect(pane.of('close')).toEqual([['close', 'surface:web#1']]);
    expect(context()).toBeNull();
  });

  it('destroys a pane webview with its Surface on a kill', async () => {
    const pane = installPaneWebview(fake);
    await act(async () => root.render(<Wall restoredLathLayout={webviewLayout('webview')} initialMode="command" />));
    await flush();

    expect((await dispatchKill('surface:web'))?.ok).toBe(true);
    expect(pane.of('close')).toEqual([['close', 'surface:web#1']]);
  });

  it('opens a pane webview\'s new-window target as a tab in its pane', async () => {
    const pane = installPaneWebview(fake);
    await act(async () => root.render(<Wall restoredLathLayout={webviewLayout('webview')} initialMode="command" />));
    await flush();

    await act(async () => { pane.emit({ id: 'surface:web#1', kind: 'open-window', url: 'https://example.com/popup' }); });
    await flush();
    expect(leafIds()).toEqual(['surface:web']);
    expect(pane.of('open').at(-1)).toEqual(['open', 'surface:web#2', 'https://example.com/popup']);
  });

  it('carries every tab from a provider to the webview and back, opening only the active one\'s view', async () => {
    const { requests } = hostBrowsers({ launch: async () => ({ ok: true, session: 'ab-relaunch', stream: 4321 }) });
    const pane = installPaneWebview(fake);
    await act(async () => root.render(<Wall restoredLathLayout={tabbedLayout} initialMode="command" />));
    await flush();

    await act(async () => { getAgentBrowserScreenController('surface:ab-pane')?.actions.setRenderMode?.('webview'); });
    await flush();
    expect(new Set(pane.of('open').map((call) => call.join()))).toEqual(new Set([['open', 'surface:ab-pane#2', 'https://b.example/'].join()]));
    expect(getAgentBrowserScreenController('surface:ab-pane')?.tabs?.snapshot().map((tab) => tab.url))
      .toEqual(['https://a.example/', 'https://b.example/', 'https://c.example/']);

    await act(async () => { getAgentBrowserScreenController('surface:ab-pane')?.actions.setRenderMode?.('agent-browser-screencast'); });
    await flush();
    expect(pane.of('close').map(([, id]) => id)).toEqual(['surface:ab-pane#1', 'surface:ab-pane#2', 'surface:ab-pane#3']);
    expect(requests('launch')).toEqual([expect.objectContaining({ tabs: { urls: ['https://a.example/', 'https://b.example/', 'https://c.example/'], active: 1 } })]);
    expect(await minimizedTabCount()).toBe('3');
  });

  /** One control request, its response. */
  const controlRequest = async (method: string, params: Record<string, unknown>) => {
    let response: { ok: boolean; error?: string; result?: Record<string, unknown> } | undefined;
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: { method, params, respond: (r: typeof response) => { response = r; } },
      }));
    });
    await flush();
    return response;
  };

  it('opens dor webview as a webview Surface, which dor lists as webview and neither drives nor sizes', async () => {
    const pane = installPaneWebview(fake);
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();

    const opened = await controlRequest(SURFACE_CONTROL_METHODS.webview, { url: 'https://example.com/login', focus: false });
    expect(opened).toMatchObject({ ok: true, result: { status: 'created', url: 'https://example.com/login', minimized: false } });
    const id = opened!.result!.surfaceId as string;
    expect(pane.of('open').at(-1)).toEqual(['open', `${id}#1`, 'https://example.com/login']);

    const listed = await controlRequest(SURFACE_CONTROL_METHODS.list, {});
    expect((listed!.result!.surfaces as Array<{ id: string }>).find((surface) => surface.id === id))
      .toMatchObject({ kind: 'browser', renderMode: 'webview' });

    const refusal = (provider: string) => `surface '${id}' is not ${provider} rendered (render_mode: webview) — a webview cannot be driven; open its page with dor agent-browser open https://example.com/login`;
    expect(await dispatchResolveBrowser(id)).toEqual({ ok: false, error: refusal('agent-browser') });
    expect(await controlRequest(SURFACE_CONTROL_METHODS.browserViewport, { provider: 'playwright', surface: id }))
      .toEqual({ ok: false, error: refusal('playwright') });
  });

  it('lists the chat a Tool last reported as its Surface\'s, minimized or not', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialDoors={[{
      id: 'surface:thread', title: 'ttt', component: 'tool', tabComponent: 'tool',
      params: { surfaceType: 'tool', command: 'ttt', cwd: '/repo', toolName: 'ttt', toolRender: 'iframe', toolPort: 'announced' },
    }]} />));
    await flush();
    await act(async () => { recordToolEvents('surface:thread', [{ kind: 'toolState', state: { dirty: false, chat: { owner: 't3', id: 'mcp:1' } } }]); });
    const rows = (await controlRequest(SURFACE_CONTROL_METHODS.list, {}))!.result!.surfaces as Array<{ id: string; chat?: string }>;
    expect(rows.map((row) => [row.id, row.chat])).toEqual([['surface:a', undefined], ['surface:thread', 'chat:t3_mcp:1']]);
  });

  it('refuses dor webview before any pane opens where the host has no pane webviews, naming what shows the page', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();

    expect(await controlRequest(SURFACE_CONTROL_METHODS.webview, { url: 'http://localhost:5173/' }))
      .toEqual({ ok: false, error: 'this host has no webview panes — open it with dor iframe http://localhost:5173/' });
    expect(await controlRequest(SURFACE_CONTROL_METHODS.webview, { url: 'https://example.com/' }))
      .toEqual({ ok: false, error: 'this host has no webview panes — open it with dor agent-browser open https://example.com/' });
    installPaneWebview(fake);
    expect(await controlRequest(SURFACE_CONTROL_METHODS.webview, { url: 'javascript:alert(1)' }))
      .toEqual({ ok: false, error: 'url must be an http:// or https:// URL' });
    expect(leafIds()).toEqual(['surface:a']);
  });

  const webviewTabUrls = (id: string) => getAgentBrowserScreenController(id)?.tabs?.snapshot().map((tab) => `${tab.active ? '*' : ''}${tab.url}`);
  const flashed = (id: string) => container.querySelector(`[data-pane-header-for="${id}"] [data-surface-flash]`) !== null;

  it('opens dor webview in the Workspace\'s webview Surface as a new tab, flashing its header', async () => {
    const pane = installPaneWebview(fake);
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();
    const first = await controlRequest(SURFACE_CONTROL_METHODS.webview, { url: 'https://a.example/', focus: false });
    const id = first!.result!.surfaceId as string;
    const panes = leafIds();
    expect(flashed(id)).toBe(false);

    expect(await controlRequest(SURFACE_CONTROL_METHODS.webview, { url: 'https://b.example/', focus: false }))
      .toEqual({ ok: true, result: { status: 'existing', surfaceId: id, url: 'https://b.example/', minimized: false } });
    expect(leafIds()).toEqual(panes);
    expect(webviewTabUrls(id)).toEqual(['https://a.example/', '*https://b.example/']);
    expect(pane.of('open').at(-1)).toEqual(['open', `${id}#2`, 'https://b.example/']);
    expect(flashed(id)).toBe(true);
  });

  it('brings forward the webview tab a terminal link names, deceptive text or not, without a dialog', async () => {
    installPaneWebview(fake);
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();
    const id = (await controlRequest(SURFACE_CONTROL_METHODS.webview, { url: 'https://a.example/', focus: false }))!.result!.surfaceId as string;
    await controlRequest(SURFACE_CONTROL_METHODS.webview, { url: 'https://b.example/', focus: false });
    act(() => requestExternalLinkConfirmation('https://a.example/', 'https://trusted.example/', { surfaceId: 'surface:a' }, true));
    expect(getExternalLinkConfirmationSnapshot()).toBeNull();
    expect(webviewTabUrls(id)).toEqual(['*https://a.example/', 'https://b.example/']);
    act(() => requestExternalLinkConfirmation('https://c.example/', 'https://trusted.example/', { surfaceId: 'surface:a' }, true));
    expect(getExternalLinkConfirmationSnapshot()).not.toBeNull();
    act(() => clearExternalLinkConfirmation());
  });

  it('selects the tab already showing a dor webview URL, fragment aside, rather than open another', async () => {
    installPaneWebview(fake);
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();
    const id = (await controlRequest(SURFACE_CONTROL_METHODS.webview, { url: 'https://a.example/', focus: false }))!.result!.surfaceId as string;
    await controlRequest(SURFACE_CONTROL_METHODS.webview, { url: 'https://b.example/', focus: false });

    expect(await controlRequest(SURFACE_CONTROL_METHODS.webview, { url: 'https://a.example/#top', focus: false }))
      .toMatchObject({ ok: true, result: { status: 'existing', surfaceId: id } });
    expect(webviewTabUrls(id)).toEqual(['*https://a.example/', 'https://b.example/']);
  });

  it('reattaches a minimized webview Surface to show a dor webview URL in it', async () => {
    installPaneWebview(fake);
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();
    const id = (await controlRequest(SURFACE_CONTROL_METHODS.webview, { url: 'https://a.example/', focus: false }))!.result!.surfaceId as string;
    await act(async () => { container.querySelector<HTMLElement>(`[data-lath-leaf="${id}"] [aria-label="Minimize"]`)!.click(); });
    await flush();
    expect(container.querySelector(`[data-door-id="${id}"]`)).not.toBeNull();

    expect(await controlRequest(SURFACE_CONTROL_METHODS.webview, { url: 'https://b.example/', focus: false }))
      .toEqual({ ok: true, result: { status: 'existing', surfaceId: id, url: 'https://b.example/', minimized: false } });
    expect(container.querySelector(`[data-door-id="${id}"]`)).toBeNull();
    expect(webviewTabUrls(id)).toEqual(['https://a.example/', '*https://b.example/']);
  });

  it('never shows a dor webview or dor iframe URL in a Tool or an automated browser, even one at that URL', async () => {
    installPaneWebview(fake);
    // A Tool serving its page, as a running command restores it.
    terminalRegistry.applyTerminalSemanticEvents('surface:tool-a', [{ type: 'commandLine', commandLine: 'pnpm storybook' }, { type: 'commandStart' }]);
    try {
      await act(async () => root.render(<Wall
        restoredLathLayout={{
          version: 1,
          tree: { root: { kind: 'leaf', id: 'surface:tool-a' } },
          leafMeta: { 'surface:tool-a': { component: 'tool', tabComponent: 'tool', title: 'storybook', params: {
            surfaceType: 'tool', command: 'pnpm storybook', cwd: '/repo', toolName: 'storybook',
            toolRender: 'iframe', toolPort: 'announced', renderMode: 'iframe', url: 'http://localhost:6006/',
          } } },
        }}
        initialDoors={[{ id: 'surface:ab-door', title: 'a.example', component: 'browser', tabComponent: 'surface',
          params: { surfaceType: 'browser', renderMode: 'agent-browser-screencast', session: 'ab-live', url: 'https://a.example/' } }]}
        initialMode="command"
      />));
      await flush();

      for (const [method, url] of [[SURFACE_CONTROL_METHODS.iframe, 'http://localhost:6006/'], [SURFACE_CONTROL_METHODS.webview, 'https://a.example/']]) {
        const opened = await controlRequest(method, { url, focus: false });
        expect(opened).toMatchObject({ ok: true, result: { status: 'created' } });
        expect(['surface:tool-a', 'surface:ab-door']).not.toContain(opened!.result!.surfaceId);
      }
    } finally {
      act(() => terminalRegistry.removeTerminalPaneState('surface:tool-a'));
    }
  });

  it('opens a second webview Surface for dor webview --fresh', async () => {
    installPaneWebview(fake);
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();
    const id = (await controlRequest(SURFACE_CONTROL_METHODS.webview, { url: 'https://a.example/', focus: false }))!.result!.surfaceId as string;

    const second = await controlRequest(SURFACE_CONTROL_METHODS.webview, { url: 'https://a.example/', focus: false, fresh: true });
    expect(second).toMatchObject({ ok: true, result: { status: 'created' } });
    expect(second!.result!.surfaceId).not.toBe(id);
    expect(leafIds()).toEqual(expect.arrayContaining([id, second!.result!.surfaceId]));
  });

  it('reveals the iframe Surface already showing a dor iframe URL, and opens a pane for any other', async () => {
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
      await flush();
      const id = (await controlRequest(SURFACE_CONTROL_METHODS.iframe, { url: 'http://localhost:5173/', focus: false }))!.result!.surfaceId as string;
      await act(async () => { container.querySelector<HTMLElement>(`[data-lath-leaf="${id}"] [aria-label="Minimize"]`)!.click(); });
      await flush();
      expect(container.querySelector(`[data-door-id="${id}"]`)).not.toBeNull();

      expect(await controlRequest(SURFACE_CONTROL_METHODS.iframe, { url: 'http://localhost:5173/', focus: false }))
        .toEqual({ ok: true, result: { status: 'existing', surfaceId: id, url: 'http://localhost:5173/', minimized: false } });
      expect(container.querySelector(`[data-door-id="${id}"]`)).toBeNull();
      expect(flashed(id)).toBe(true);
      expect(await controlRequest(SURFACE_CONTROL_METHODS.iframe, { url: 'http://localhost:5173/docs', focus: false }))
        .toMatchObject({ ok: true, result: { status: 'created' } });
      expect(await controlRequest(SURFACE_CONTROL_METHODS.iframe, { url: 'http://localhost:5173/', focus: false, fresh: true }))
        .toMatchObject({ ok: true, result: { status: 'created' } });
      expect(leafIds()).toHaveLength(4);
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  /** An iframe page's new-tab request for `url`, from the proxy. */
  const requestNewTab = (url: string) => act(async () => {
    window.dispatchEvent(new MessageEvent('message', { origin: 'http://127.0.0.1:61234', source: container.querySelector('iframe')?.contentWindow ?? null, data: { __dormouse: 'open-window', url } }));
  });
  const confirmNewTab = async () => {
    await act(async () => { Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent === 'Open in webview')!.click(); });
    await flush();
  };

  it('opens an iframe\'s new tabs in one webview Surface where the host has them, created beside the source first', async () => {
    const { requests } = hostBrowsers();
    const pane = installPaneWebview(fake);
    (fake as PlatformAdapter).createIframeProxyUrl = vi.fn(async () => ({ ok: true as const, url: 'http://127.0.0.1:61234/' }));
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
      await flush();
      const source = (await dispatchIframe('http://localhost:5173/')).id;
      const before = leafIds();
      await requestNewTab('https://accounts.example/login');
      await confirmNewTab();

      const [web] = leafIds().filter((id) => !before.includes(id));
      expect(leafIds()).toEqual([...before.slice(0, before.indexOf(source) + 1), web, ...before.slice(before.indexOf(source) + 1)]);
      expect(pane.of('open').at(-1)).toEqual(['open', `${web}#1`, 'https://accounts.example/login']);
      expect(requests('launch')).toEqual([]);

      // An http:// page the iframe could frame lands as a tab there too, with
      // no advice to use another renderer.
      const withWeb = leafIds();
      await requestNewTab('http://127.0.0.1:61234/docs');
      expect(container.textContent).not.toContain('work better in');
      await confirmNewTab();
      expect(leafIds()).toEqual(withWeb);
      expect(webviewTabUrls(web)).toEqual(['https://accounts.example/login', '*http://localhost:5173/docs']);
      expect(flashed(web)).toBe(true);
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('reattaches and focuses a minimized webview Surface for an iframe\'s new tab', async () => {
    installPaneWebview(fake);
    (fake as PlatformAdapter).createIframeProxyUrl = vi.fn(async () => ({ ok: true as const, url: 'http://127.0.0.1:61234/' }));
    const onEvent = vi.fn();
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" onEvent={onEvent} />));
      await flush();
      const web = (await controlRequest(SURFACE_CONTROL_METHODS.webview, { url: 'https://a.example/', focus: false }))!.result!.surfaceId as string;
      await act(async () => { container.querySelector<HTMLElement>(`[data-lath-leaf="${web}"] [aria-label="Minimize"]`)!.click(); });
      await flush();
      await dispatchIframe('http://localhost:5173/');

      await requestNewTab('https://b.example/');
      await confirmNewTab();
      expect(container.querySelector(`[data-door-id="${web}"]`)).toBeNull();
      expect(webviewTabUrls(web)).toEqual(['https://a.example/', '*https://b.example/']);
      // Focused, as the user asked: the minimize left the Door selected.
      expect(onEvent.mock.calls.map(([event]) => event).filter((event) => event.type === 'modeChange').at(-1)).toEqual({ type: 'modeChange', mode: 'passthrough' });
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('answers dor with the same id after an iframe → agent-browser swap', async () => {
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    hostBrowsers({ launch: async () => ({ ok: true, session: 'surface:swapped', stream: 4321 }) });
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
      await flush();
      const iframe = await dispatchIframe('http://localhost:5173/');
      await act(async () => { getAgentBrowserScreenController(iframe.id)?.actions.setRenderMode?.('agent-browser-screencast'); });
      await flush();

      expect(leafIds()).toEqual([iframe.id, 'surface:a']);
      expect(await dispatchAgentBrowserResponse({ session: 'surface:swapped', surface: 'surface:a' })).toMatchObject({ ok: true, result: { status: 'existing', surfaceId: iframe.id } });
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('binds a minimized pane restored after a failed provider swap to a live controller', async () => {
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(true);
    const pwOpen = Promise.withResolvers<{ ok: boolean; error?: string }>();
    const { requests } = hostBrowsers({
      launch: (request) => request.provider === 'playwright' ? pwOpen.promise : Promise.resolve({ ok: true, session: 'relaunched', stream: 4321 }),
    });
    try {
      await act(async () => {
        root.render(<Wall
          restoredLathLayout={abPaneLayout}
          initialMode="command"
        />);
      });
      await flush();
      await act(async () => { getAgentBrowserScreenController('surface:ab-pane')?.actions.setRenderMode?.('playwright-screencast'); });
      await flush();
      expect(leafIds()).toEqual(['surface:ab-pane']);
      await act(async () => { container.querySelector<HTMLElement>('[data-lath-leaf="surface:ab-pane"]')!.querySelector<HTMLButtonElement>('[aria-label="Minimize"]')!.click(); });
      await flush();

      // Playwright is not installed: the Door comes back as agent-browser, in
      // the session it had.
      await act(async () => { pwOpen.resolve({ ok: false, error: 'playwright-cli is not installed' }); });
      await flush();
      expect(requests('launch')).toContainEqual(expect.objectContaining({
        provider: 'agent-browser', binding: { session: 'ab-live' }, op: 'launch', url: 'http://localhost:5173/', headed: false,
      }));
      expect(getAgentBrowserSurfaceController('surface:ab-pane')?.provider).toBe('agent-browser');
      expect(getAgentBrowserScreenController('surface:ab-pane')?.snapshot().renderMode).toBe('agent-browser-screencast');
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('gives a pane restored mid-launch its creator\'s fallback when the launch fails', async () => {
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(true);
    hostBrowsers({ launch: async () => ({ ok: false, error: 'agent-browser binary not found' }) });
    try {
      // Persisted before either launch answered: a new-tab pane, and a swap
      // away from the embed.
      await act(async () => {
        root.render(<Wall
          restoredLathLayout={{ version: 1, tree: { root: { kind: 'split', dir: 'row', children: [
            { node: { kind: 'leaf', id: 'surface:new-tab' }, weight: 0.5 },
            { node: { kind: 'leaf', id: 'surface:swapped' }, weight: 0.5 },
          ] } }, leafMeta: {
            'surface:new-tab': { component: 'browser', tabComponent: 'surface', title: 'accounts.example', params: {
              surfaceType: 'browser', renderMode: 'agent-browser-screencast', url: 'https://accounts.example/', launchFallback: 'close',
            } },
            'surface:swapped': { component: 'browser', tabComponent: 'surface', title: 'localhost:5173', params: {
              surfaceType: 'browser', renderMode: 'agent-browser-screencast', url: 'http://localhost:5173/',
              launchFallback: { restore: { surfaceType: 'browser', renderMode: 'iframe', url: 'http://localhost:5173/' } },
            } },
          } }}
          initialMode="command"
        />);
      });
      await flush();
      await flush();

      expect(container.querySelector('[data-lath-leaf="surface:new-tab"]')).toBeNull();
      expect(container.querySelector('[data-lath-leaf="surface:swapped"]')).not.toBeNull();
      expect(getAgentBrowserScreenController('surface:swapped')?.snapshot().renderMode).toBe('iframe');
      // The reason outlives the panel the fallback replaced.
      expect(container.querySelector('.shell-spawn-notice')?.textContent).toContain('agent-browser binary not found');
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('hands an eager render-swap session to a Surface minimized during launch', async () => {
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(true);
    let resolveOpen!: (result: { ok: boolean; session?: string; stream?: number; binaryPath?: string }) => void;
    const openResult = new Promise<{ ok: boolean; session?: string; stream?: number; binaryPath?: string }>((resolve) => {
      resolveOpen = resolve;
    });
    const { requests } = hostBrowsers({ launch: () => openResult });

    try {
      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
      });
      await flush();
      const iframeId = (await dispatchIframe('http://localhost:5173/')).id;

      await act(async () => {
        getAgentBrowserScreenController(iframeId)?.actions.setRenderMode?.('agent-browser-screencast');
      });
      await flush();
      expect(leafIds()).toEqual([iframeId]);

      await act(async () => {
        container.querySelector<HTMLElement>(`[data-lath-leaf="${iframeId}"]`)!.querySelector<HTMLButtonElement>('[aria-label="Minimize"]')!.click();
      });
      await flush();
      expect(container.querySelector(`[data-door-id="${iframeId}"]`)).not.toBeNull();

      await act(async () => {
        resolveOpen({ ok: true, session: 'dormouse_1_gui-minimized', stream: 4321, binaryPath: '/usr/bin/agent-browser' });
        await openResult;
      });
      await flush();

      expect(await dispatchResolveBrowser(iframeId)).toMatchObject({ ok: true, result: { binding: { session: 'dormouse_1_gui-minimized' }, fresh: false } });
      expect(requests('close').filter((request) => request.binding.session === 'dormouse_1_gui-minimized')).toEqual([]);
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('restores a minimized eager render swap to iframe when launch returns no session', async () => {
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(true);
    let resolveOpen!: (result: { ok: boolean; error?: string }) => void;
    const openResult = new Promise<{ ok: boolean; error?: string }>((resolve) => {
      resolveOpen = resolve;
    });
    hostBrowsers({ launch: () => openResult });

    try {
      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
      });
      await flush();
      const iframeId = (await dispatchIframe('http://localhost:5173/')).id;

      await act(async () => {
        getAgentBrowserScreenController(iframeId)?.actions.setRenderMode?.('agent-browser-screencast');
      });
      await flush();
      expect(leafIds()).toEqual([iframeId]);
      await act(async () => {
        container.querySelector<HTMLElement>(`[data-lath-leaf="${iframeId}"]`)!.querySelector<HTMLButtonElement>('[aria-label="Minimize"]')!.click();
      });
      await flush();

      await act(async () => {
        resolveOpen({ ok: false, error: 'launch failed' });
        await openResult;
      });
      await flush();

      expect(container.querySelector(`[data-door-id="${iframeId}"]`)).not.toBeNull();
      expect(await dispatchResolveBrowser(iframeId)).toEqual({
        ok: false,
        error: `surface '${iframeId}' is not agent-browser rendered (render_mode: iframe) — an iframe cannot be driven; open its page with dor agent-browser open http://localhost:5173/`,
      });
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('restores a failed provider swap minimized meanwhile in place, reopening the previous browser under its own key', async () => {
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    const defaultSession = sessionForKey('default');
    const events: string[] = [];
    let failPlaywright!: (result: { ok: boolean; error?: string }) => void;
    let landClose!: () => void;
    // Every agent-browser command and launch, in order; attaching, the stream
    // URL and captures are not what this test watches.
    const { browser } = hostBrowsers();
    browser.mockImplementation(async (request: BrowserRequest) => {
      if (request.op === 'attach') return { ok: true, stream: 4321 };
      if (request.provider === 'playwright') {
        return request.op === 'launch' ? new Promise((resolve) => { failPlaywright = resolve; }) : { ok: true };
      }
      if (request.op === 'view') return { ok: true, url: `ws://127.0.0.1:${request.stream}` };
      if (request.op === 'launch') {
        events.push(`launch ${request.binding.session} ${request.url}`);
        return { ok: true, session: request.binding.session, stream: 5555 };
      }
      events.push(`${request.op} ${request.binding.session}`);
      if (request.op === 'close') {
        await new Promise<void>((resolve) => { landClose = resolve; });
        events.push('close landed');
      }
      return { ok: true };
    });
    try {
      await act(async () => {
        root.render(<Wall initialMode="command" restoredLathLayout={{
          version: 1,
          tree: { root: { kind: 'split', dir: 'row', children: [
            { node: { kind: 'leaf', id: 'surface:a' }, weight: 0.5 },
            { node: { kind: 'leaf', id: 'surface:keyed-ab' }, weight: 0.5 },
          ] } },
          leafMeta: {
            'surface:a': { component: 'terminal', tabComponent: 'terminal', title: 'shell' },
            'surface:keyed-ab': { component: 'browser', tabComponent: 'surface', title: 'default', params: {
              surfaceType: 'browser', renderMode: 'agent-browser-screencast', session: defaultSession, key: 'default', url: 'http://localhost:5173/',
            } },
          },
        }} />);
      });
      await flush();

      await act(async () => { getAgentBrowserScreenController('surface:keyed-ab')?.actions.setRenderMode?.('playwright-screencast'); });
      await flush();
      expect(leafIds()).toEqual(['surface:a', 'surface:keyed-ab']);
      await act(async () => {
        container.querySelector<HTMLElement>('[data-lath-leaf="surface:keyed-ab"]')!.querySelector<HTMLButtonElement>('[aria-label="Minimize"]')!.click();
      });
      await flush();

      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await act(async () => { failPlaywright({ ok: false, error: 'playwright-cli was not found' }); });
      await flush();
      warn.mockRestore();
      // Back to agent-browser in the Door it was minimized to, reopened in the
      // session its key names once the swap's close of it has been answered…
      expect(container.querySelector('[data-door-id="surface:keyed-ab"]')).not.toBeNull();
      expect(events).toEqual([`close ${defaultSession}`]);
      await act(async () => { landClose(); });
      await flush();
      expect(events).toEqual([`close ${defaultSession}`, 'close landed', `launch ${defaultSession} http://localhost:5173/`]);
      expect(await dispatchResolveBrowser('surface:keyed-ab')).toMatchObject({ ok: true, result: { binding: { session: defaultSession } } });
      // …so `dor agent-browser --key default` drives it rather than opening a second pane.
      let reused: { ok: boolean; result?: { status: string; surfaceId: string } } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.browser,
            params: { provider: 'agent-browser', key: 'default', session: defaultSession, wsPort: 5555, surface: 'surface:a' },
            respond: (r: typeof reused) => { reused = r; },
          },
        }));
      });
      await flush();
      expect(reused).toMatchObject({ ok: true, result: { status: 'existing', surfaceId: 'surface:keyed-ab' } });
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('restores an eager render swap to iframe when launch rejects', async () => {
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(true);
    hostBrowsers({ launch: async () => { throw new Error('transport failed'); } });

    try {
      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
      });
      await flush();
      const iframeId = (await dispatchIframe('http://localhost:5173/')).id;

      await act(async () => {
        getAgentBrowserScreenController(iframeId)?.actions.setRenderMode?.('agent-browser-screencast');
      });
      await flush();

      expect(leafIds()).toEqual([iframeId]);
      expect(getAgentBrowserScreenController(iframeId)?.snapshot().renderMode).toBe('iframe');
      expect(await dispatchResolveBrowser(iframeId)).toEqual({
        ok: false,
        error: `surface '${iframeId}' is not agent-browser rendered (render_mode: iframe) — an iframe cannot be driven; open its page with dor agent-browser open http://localhost:5173/`,
      });
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('allows a Tool to use playwright screencast but refuses popouts', async () => {
    const offered = vi.spyOn(browserAutomation, 'offeredRenderModes')
      .mockReturnValue(['agent-browser-screencast', 'agent-browser-popout', 'playwright-screencast', 'playwright-popout', 'iframe']);
    const { browser, requests } = hostBrowsers({
      launch: async (request) => request.provider === 'playwright'
        ? { ok: true, session: 'gui-pw', stream: 4321 }
        : { ok: true, session: 'gui-ab', stream: 4322 },
    });
    // Serving: a Tool whose command is not running retires its browser.
    terminalRegistry.applyTerminalSemanticEvents('surface:tool-a', [
      { type: 'commandLine', commandLine: 'pnpm storybook' },
      { type: 'commandStart' },
    ]);
    try {
      await act(async () => {
        root.render(<Wall
          restoredLathLayout={{
            version: 1,
            tree: { root: { kind: 'leaf', id: 'surface:tool-a' } },
            leafMeta: {
              'surface:tool-a': {
                component: 'tool',
                tabComponent: 'tool',
                title: 'storybook',
                params: {
                  surfaceType: 'tool',
                  command: 'pnpm storybook',
                  cwd: '/repo',
                  toolName: 'storybook',
                  toolRender: 'iframe',
                  toolPort: 'announced',
                  renderMode: 'iframe',
                  url: 'http://localhost:6006/',
                },
              },
            },
          }}
          initialMode="command"
        />);
      });
      await flush();
      const controller = () => getAgentBrowserScreenController('surface:tool-a');
      expect(controller()?.snapshot().renderMode).toBe('iframe');

      for (const mode of ['playwright-popout', 'agent-browser-popout'] as const) {
        await act(async () => { controller()?.actions.setRenderMode?.(mode); });
        await flush();
      }
      expect(browser.mock.calls.filter(([request]) => request.provider === 'playwright')).toEqual([]);
      expect(requests('launch')).toEqual([]);
      expect(controller()?.snapshot().renderMode).toBe('iframe');

      await act(async () => { controller()?.actions.setRenderMode?.('playwright-screencast'); });
      await flush();
      expect(requests('launch')).toEqual([expect.objectContaining({
        provider: 'playwright', binding: { session: 'dormouse_1_tool-surface-tool-a', cwd: '/repo' }, op: 'launch', url: 'http://localhost:6006/', headed: false,
      })]);
    } finally {
      offered.mockRestore();
      act(() => terminalRegistry.removeTerminalPaneState('surface:tool-a'));
    }
  });

  it('gives a Tool its embed back when its swap to agent-browser cannot launch', async () => {
    const { requests } = hostBrowsers({ launch: async () => ({ ok: false, error: 'agent-browser binary not found' }) });
    terminalRegistry.applyTerminalSemanticEvents('surface:tool-a', [
      { type: 'commandLine', commandLine: 'pnpm storybook' },
      { type: 'commandStart' },
    ]);
    try {
      await act(async () => {
        root.render(<Wall
          restoredLathLayout={{
            version: 1,
            tree: { root: { kind: 'leaf', id: 'surface:tool-a' } },
            leafMeta: {
              'surface:tool-a': {
                component: 'tool', tabComponent: 'tool', title: 'storybook',
                params: {
                  surfaceType: 'tool', command: 'pnpm storybook', cwd: '/repo', toolName: 'storybook',
                  toolRender: 'iframe', toolPort: 'announced', renderMode: 'iframe', url: 'http://localhost:6006/',
                },
              },
            },
          }}
          initialMode="command"
        />);
      });
      await flush();
      await act(async () => { getAgentBrowserScreenController('surface:tool-a')?.actions.setRenderMode?.('agent-browser-screencast'); });
      await flush();
      expect(requests('launch')).toEqual([expect.objectContaining({
        provider: 'agent-browser', binding: { session: 'dormouse_1_tool-surface-tool-a', cwd: '/repo' }, op: 'launch', url: 'http://localhost:6006/', headed: false,
      })]);
      expect(getAgentBrowserScreenController('surface:tool-a')?.snapshot().renderMode).toBe('iframe');
    } finally {
      act(() => terminalRegistry.removeTerminalPaneState('surface:tool-a'));
    }
  });

  it.each([
    ['agent-browser-screencast', 'agent-browser'],
    ['playwright-screencast', 'playwright'],
  ] as const)('refuses a render swap to %s away from an iframe surface holding a non-http(s) URL', async (mode, provider) => {
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(true);
    const { requests } = hostBrowsers({
      launch: async (request) => request.provider === 'playwright'
        ? { ok: true, session: 'gui-pw', stream: 4322 }
        : { ok: true, session: 'dormouse_1_gui-a1b2c3', stream: 4321 },
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
      });
      await flush();
      const iframeId = (await dispatchIframe('http://localhost:5173/')).id;

      // The header's URL editor is the writer the control socket never sees:
      // `normalizeNavUrl` keeps a typed `data:` scheme on purpose, so `params.url`
      // (and the chrome URL this swap reads first) can hold one. IframePanel
      // refuses to frame it; the swap must refuse to spawn it too, rather than
      // opening it in a real Chromium tab.
      await act(async () => {
        getAgentBrowserScreenController(iframeId)?.chromeActions.navigate('data:text/html,<script>alert(1)</script>');
      });
      await flush();

      await act(async () => {
        getAgentBrowserScreenController(iframeId)?.actions.setRenderMode?.(mode);
      });
      await flush();

      expect(requests('launch')).toEqual([]);
      expect(getAgentBrowserScreenController(iframeId)?.snapshot().renderMode).toBe('iframe');
      // The Display modal closes itself on Apply, so the console is the only
      // channel this refusal has of its own.
      expect(warn).toHaveBeenCalledWith(
        `[dormouse] cannot swap surface '${iframeId}' to ${provider}: `
        + "'data:text/html,<script>alert(1)</script>' is not an http(s) URL",
      );
    } finally {
      warn.mockRestore();
      untouchedSpy.mockRestore();
    }
  });

  it('resolves a browser surface handle to its agent-browser session, and gates the rest', async () => {
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    hostBrowsers();

    try {
      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
      });
      await flush();

      // An ab-rendered surface bound to a GUI-minted session — the name no
      // `--key` can produce, which is the point of addressing by handle.
      const abId = await dispatchAgentBrowser({ session: 'dormouse_1_gui-a1b2c3', surface: 'surface:a' });
      const iframeId = (await dispatchIframe('http://localhost:5173/')).id;

      expect(await dispatchResolveBrowser(abId)).toMatchObject({ ok: true, result: { binding: { session: 'dormouse_1_gui-a1b2c3' }, fresh: false, headed: false } });
      // A parked ab surface keeps its daemon session, so a minimized target resolves.
      await act(async () => {
        container.querySelector<HTMLButtonElement>(`[data-lath-leaf="${abId}"] [aria-label="Minimize"]`)!.click();
      });
      await flush();
      expect(await dispatchResolveBrowser(abId)).toMatchObject({ ok: true });

      // Gate 1: a terminal has no browser at all.
      expect(await dispatchResolveBrowser('surface:a')).toEqual({
        ok: false,
        error: "surface 'surface:a' has no browser (kind: terminal)",
      });
      // Gate 2: an iframe renderer has a browser but no agent-browser session.
      expect(await dispatchResolveBrowser(iframeId)).toEqual({
        ok: false,
        error: `surface '${iframeId}' is not agent-browser rendered (render_mode: iframe) — an iframe cannot be driven; open its page with dor agent-browser open http://localhost:5173/`,
      });

      // A managed `--key` no Surface holds is the key's own session. A bare
      // Wall — a VS Code webview, the website — has no Workspace id, so it
      // mints a scope of its own: two webviews' `--key default` are two
      // browsers, and a Wall mounted afresh is another scope again.
      const keyed = await dispatchResolveAgentBrowserKey('storybook') as { ok: boolean; result: { binding: { session: string } } };
      expect(keyed.result.binding.session).toMatch(/^dormouse_w[0-9a-f]{8}_storybook$/);
      expect(await dispatchResolveAgentBrowserKey('storybook')).toEqual(keyed);
      await act(async () => {
        root.render(<Wall key="remounted" initialPaneIds={['surface:a']} initialMode="command" />);
      });
      await flush();
      const remounted = await dispatchResolveAgentBrowserKey('storybook') as { ok: boolean; result: { binding: { session: string } } };
      expect(remounted.result.binding.session).toMatch(/^dormouse_w[0-9a-f]{8}_storybook$/);
      expect(remounted.result.binding.session).not.toBe(keyed.result.binding.session);

      // A key a Surface holds keeps the session it was bound to — a pane saved
      // under the old bare-Wall name included — through the merged pair.
      await dispatchAgentBrowser({ key: 'app', session: 'dormouse_1_app', surface: 'surface:a' });
      let resolved: unknown;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.resolveBrowser,
            params: { provider: 'agent-browser', key: 'app', proposed: { cwd: '/elsewhere' } },
            respond: (r: unknown) => { resolved = r; },
          },
        }));
      });
      await flush();
      expect(resolved).toEqual({ ok: true, result: { binding: { session: 'dormouse_1_app' }, fresh: false, headed: false } });
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it.each([false, true])('drops only a live browser Door with its current metadata (killed mid-drag: %s)', async killed => {
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = () => ({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 800,
      bottom: 600,
      width: 800,
      height: 600,
      toJSON() {},
    }) as DOMRect;
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    const { requests } = hostBrowsers();

    try {
      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
      });
      await flush();
      const browserId = await dispatchAgentBrowser({
        session: 'browser-session',
        binaryPath: '/old/agent-browser',
        surface: 'surface:a',
      });
      const browserLeaf = container.querySelector<HTMLElement>(`[data-lath-leaf="${browserId}"]`)!;
      await act(async () => {
        browserLeaf.querySelector<HTMLButtonElement>('[aria-label="Minimize"]')!.click();
      });
      await flush();

      // Refresh only the live parked metadata; the Door snapshot retains the old
      // binary path, making teardown after drag-out expose which copy was restored.
      expect(await dispatchAgentBrowser({
        session: 'browser-session',
        binaryPath: '/new/agent-browser',
        surface: 'surface:a',
      })).toBe(browserId);

      const door = container.querySelector<HTMLElement>(`[data-door-id="${browserId}"]`)!;
      await act(async () => {
        door.dispatchEvent(new MouseEvent('pointerdown', {
          bubbles: true,
          button: 0,
          clientX: 100,
          clientY: 650,
        }));
      });
      act(() => {
        window.dispatchEvent(new MouseEvent('pointermove', { clientX: 5, clientY: 300 }));
      });
      await flushFrame();
      if (killed) expect((await dispatchKill(browserId))?.ok).toBe(true);
      act(() => {
        window.dispatchEvent(new MouseEvent('pointerup'));
      });
      await flush();
      expect(container.querySelector(`[data-door-id="${browserId}"]`)).toBeNull();
      const dropped = container.querySelector(`[data-lath-leaf="${browserId}"]`);
      if (killed) expect(dropped).toBeNull();
      else {
        expect(dropped?.hasAttribute('data-lath-parked')).toBe(false);
        await dispatchKill(browserId);
      }
      expect(requests('close')).toContainEqual({
        provider: 'agent-browser', binding: { session: 'browser-session', binaryPath: '/new/agent-browser' }, op: 'close',
      });
    } finally {
      untouchedSpy.mockRestore();
      HTMLElement.prototype.getBoundingClientRect = originalRect;
    }
  });

  it('removes a minimized terminal outright — only DOM-resident surfaces park', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />);
    });
    await flush();
    expect(leafCount()).toBe(2);

    const leafA = container.querySelector('[data-lath-leaf="surface:a"]')!;
    const minimize = leafA.querySelector<HTMLElement>('[aria-label="Minimize"]');
    expect(minimize).toBeTruthy();
    await act(async () => { minimize!.click(); });
    await flush();

    // A terminal's state lives in the PTY and replays on reattach, so parking it
    // would only cost memory.
    expect(container.querySelector('[data-lath-leaf="surface:a"]')).toBeNull();
    expect(leafCount()).toBe(1);
  });

  it.each(['Minimize', 'Kill'] as const)('starts the refill after %s of the last pane in that pane\'s cwd', async (control) => {
    // The stubbed pane has no registry entry to tear down, so disposal is made to
    // drop the pane state as the real teardown does.
    vi.spyOn(terminalRegistry, 'disposeSession').mockImplementation((id) => terminalRegistry.removeTerminalPaneState(id));
    terminalRegistry.seedTerminalManualCwd('surface:a', '/repo');
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();

    await clickHeaderControl('surface:a', control);

    const refillId = container.querySelector('[data-lath-leaf]')?.getAttribute('data-lath-leaf');
    try {
      expect(refillId).toBeTruthy();
      expect(refillId).not.toBe('surface:a');
      expect(pendingShellOpts.get(refillId!)?.cwd).toBe('/repo');
    } finally {
      if (refillId) pendingShellOpts.delete(refillId);
      act(() => terminalRegistry.removeTerminalPaneState('surface:a'));
    }
  });

  it('gives a shell selection that replaces an untouched pane a new Surface', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockImplementation((id) => id === 'surface:a');

    try {
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:new-terminal', {
          detail: {
            shell: '/bin/zsh',
            name: 'zsh',
            replaceUntouched: true,
          },
        }));
      });
      await flush();

      let listed: { result?: { surfaces: Array<{ id: string }> } } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.list,
            params: {},
            respond: (r: typeof listed) => { listed = r; },
          },
        }));
      });
      await flush();

      expect(listed?.result?.surfaces).toHaveLength(1);
      const replacement = listed!.result!.surfaces[0];
      expect(replacement).toMatchObject({ id: 'surface:1' });
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('gives a shell selection that replaces an untouched selected door a new Surface', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockImplementation((id) => id === 'surface:a');

    try {
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
      });
      await flush();
      expect(container.querySelector('[data-door-id="surface:a"]')).not.toBeNull();

      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:new-terminal', {
          detail: {
            shell: '/bin/zsh',
            name: 'zsh',
            replaceUntouched: true,
          },
        }));
      });
      await flush();
      await flushFrame();
      await flush();

      let listed: { result?: { surfaces: Array<{ id: string }> } } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.list,
            params: {},
            respond: (r: typeof listed) => { listed = r; },
          },
        }));
      });
      await flush();

      expect(listed?.result?.surfaces).toHaveLength(2);
      expect(listed!.result!.surfaces.map((surface) => surface.id)).toEqual(['surface:1', 'surface:2']);
      expect(listed!.result!.surfaces.some((surface) => surface.id === 'surface:a')).toBe(false);
      expect(container.querySelector('[data-door-id="surface:a"]')).toBeNull();
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('requires confirmation before killing an untouched tool', async () => {
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockImplementation((id) => id === 'surface:tool-a');
    try {
      await act(async () => {
        root.render(<Wall
          restoredLathLayout={{
            version: 1,
            tree: { root: { kind: 'leaf', id: 'surface:tool-a' } },
            leafMeta: {
              'surface:tool-a': {
                component: 'tool',
                tabComponent: 'tool',
                title: 'storybook',
                params: {
                  surfaceType: 'tool',
                  command: 'pnpm storybook',
                  cwd: '/repo',
                  toolName: 'storybook',
                  toolRender: 'iframe',
                  toolPort: 'announced',
                },
              },
            },
          }}
          initialMode="command"
        />);
      });
      await flush();

      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-lath-leaf="surface:tool-a"] [aria-label="Kill"]')!.click();
      });
      await flush();

      expect(document.body.textContent).toContain('Confirm kill');
      expect(container.querySelector('[data-lath-leaf="surface:tool-a"]')).not.toBeNull();
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('does not shell-replace an untouched tool', async () => {
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockImplementation((id) => id === 'surface:tool-a');
    try {
      await act(async () => {
        root.render(<Wall
          restoredLathLayout={{
            version: 1,
            tree: { root: { kind: 'leaf', id: 'surface:tool-a' } },
            leafMeta: {
              'surface:tool-a': {
                component: 'tool',
                tabComponent: 'tool',
                title: 'storybook',
                params: {
                  surfaceType: 'tool',
                  command: 'pnpm storybook',
                  cwd: '/repo',
                  toolName: 'storybook',
                  toolRender: 'iframe',
                  toolPort: 'announced',
                },
              },
            },
          }}
          initialMode="command"
        />);
      });
      await flush();

      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:new-terminal', {
          detail: { name: 'zsh', replaceUntouched: true },
        }));
      });
      await flush();

      expect(container.querySelector('[data-lath-leaf="surface:tool-a"]')).not.toBeNull();
      expect(leafCount()).toBe(2);
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('ignores zoom keyboard requests while a door is selected', async () => {
    const onEvent = vi.fn();
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" onEvent={onEvent} />);
    });
    await flush();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
    });
    await flush();
    expect(container.querySelector('[data-door-id="surface:a"]')).not.toBeNull();

    onEvent.mockClear();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', bubbles: true }));
    });
    await flush();

    expect(onEvent).not.toHaveBeenCalledWith({ type: 'zoomChange', zoomed: true });
  });

  it('gives passthrough focus to a pane when it gains zoom, and keeps the zoom in command mode until `z` again', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    const onEvent = vi.fn();
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" onEvent={onEvent} />);
    });
    await flush();
    onEvent.mockClear();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', bubbles: true }));
    });
    await flush();

    expect(onEvent).toHaveBeenCalledWith({ type: 'zoomChange', zoomed: true });
    expect(onEvent).toHaveBeenCalledWith({ type: 'modeChange', mode: 'passthrough' });
    expect(container.querySelector('[data-session-id="surface:a"]')?.getAttribute('data-focused')).toBe('true');
    const unzoom = container.querySelector<HTMLButtonElement>('button[aria-label="Unzoom"]');
    expect(unzoom).not.toBeNull();
    // The window is not focused, so Wall renders the inactive header palette
    // here; the surface-header unit test covers the active pair.
    expect(unzoom?.className).toContain('bg-header-inactive-fg');
    expect(unzoom?.className).toContain('text-header-inactive-bg');

    // The normal passthrough-exit gesture gives focus back to command mode; the
    // selection stays on the pane, and so does its zoom.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', code: 'AltLeft', location: 1, bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', code: 'AltRight', location: 2, bubbles: true }));
    });
    await flush();

    expect(onEvent).toHaveBeenCalledWith({ type: 'modeChange', mode: 'command' });
    expect(onEvent).not.toHaveBeenCalledWith({ type: 'zoomChange', zoomed: false });
    expect(container.querySelector('[data-session-id="surface:a"]')?.getAttribute('data-focused')).toBe('false');

    // `z` on the zoomed pane in command mode unzooms it, staying in command mode.
    onEvent.mockClear();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', bubbles: true }));
    });
    await flush();
    expect(onEvent).toHaveBeenCalledWith({ type: 'zoomChange', zoomed: false });
    expect(onEvent).not.toHaveBeenCalledWith({ type: 'modeChange', mode: 'passthrough' });
  });

  it('unzooms the focused pane when another pane gains focus', async () => {
    const onEvent = vi.fn();
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" onEvent={onEvent} />);
    });
    await flush();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', bubbles: true }));
    });
    await flush();
    expect(container.querySelector('[data-session-id="surface:a"]')?.getAttribute('data-focused')).toBe('true');
    expect(container.querySelectorAll('button[aria-label="Unzoom"]')).toHaveLength(1);
    expect(container.querySelector('[data-lath-leaf="surface:a"] button[aria-label="Unzoom"]')).not.toBeNull();
    expect(container.querySelector('[data-lath-leaf="surface:b"] button[aria-label="Zoom"]')).not.toBeNull();

    onEvent.mockClear();
    const paneBHeader = container.querySelector<HTMLElement>('[data-lath-leaf="surface:b"] .lath-leaf-header > div');
    expect(paneBHeader).not.toBeNull();
    await act(async () => {
      paneBHeader!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    await flush();

    expect(onEvent).toHaveBeenCalledWith({ type: 'zoomChange', zoomed: false });
    expect(onEvent).toHaveBeenCalledWith({ type: 'selectionChange', id: 'surface:b', kind: 'pane' });
    expect(container.querySelector('[data-session-id="surface:a"]')?.getAttribute('data-focused')).toBe('false');
    expect(container.querySelector('[data-session-id="surface:b"]')?.getAttribute('data-focused')).toBe('true');
  });

  it('hands zoom over when a partially exposed pane\'s Zoom control is clicked', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />);
    });
    await flush();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', bubbles: true }));
    });
    await flush();
    expect(container.querySelector('[data-lath-leaf="surface:a"] button[aria-label="Unzoom"]')).not.toBeNull();

    // The elevated pane exposes a perimeter, so pane-b's Zoom control is reachable
    // while pane-a is zoomed. HeaderActionButton stops mousedown, so no selection
    // runs first: onZoom itself must hand zoom over rather than only unzoom pane-a.
    const zoomB = container.querySelector<HTMLButtonElement>('[data-lath-leaf="surface:b"] button[aria-label="Zoom"]');
    expect(zoomB).not.toBeNull();
    await act(async () => {
      zoomB!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();

    expect(container.querySelector('[data-lath-leaf="surface:b"] button[aria-label="Unzoom"]')).not.toBeNull();
    expect(container.querySelectorAll('button[aria-label="Unzoom"]')).toHaveLength(1);
    expect(container.querySelector('[data-session-id="surface:b"]')?.getAttribute('data-focused')).toBe('true');
  });

  it('dor kill can target a minimized surface ref', async () => {
    let response: { ok: boolean; error?: string } | undefined;
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:7']} initialMode="command" />);
    });
    await flush();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
    });
    await flush();
    expect(container.querySelector('[data-door-id="surface:7"]')).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: {
          method: SURFACE_CONTROL_METHODS.kill,
          params: { surface: 'surface:7', confirmation: { mode: 'dangerously' } },
          respond: (r: typeof response) => { response = r; },
        },
      }));
    });
    await flush();

    expect(response?.ok).toBe(true);
    expect(response?.error).toBeUndefined();
    expect(container.querySelector('[data-door-id="surface:7"]')).toBeNull();
  });

  it('dor split can target a minimized surface and creates a sibling door', async () => {
    let response: {
      ok: boolean;
      error?: string;
      result?: { surfaceId: string; direction: string; minimized: boolean };
    } | undefined;
    const getTerminalSpy = vi
      .spyOn(terminalRegistry, 'getOrCreateTerminal')
      .mockImplementation(() => ({}) as ReturnType<typeof terminalRegistry.getOrCreateTerminal>);
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:7', 'surface:8']} initialMode="command" />);
    });
    await flush();

    try {
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
      });
      await flush();
      expect(Array.from(container.querySelectorAll('[data-door-id]')).map((el) => el.getAttribute('data-door-id'))).toEqual(['surface:7']);
      expect(leafCount()).toBe(1);

      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.split,
            params: { surface: 'surface:7' },
            respond: (r: typeof response) => { response = r; },
          },
        }));
      });
      await flush();

      expect(response?.ok).toBe(true);
      expect(response?.error).toBeUndefined();
      // Minted past the ids the Wall booted with.
      expect(response?.result?.surfaceId).toBe('surface:9');
      expect(response?.result?.direction).toBe('right');
      expect(response?.result?.minimized).toBe(true);
      expect(getTerminalSpy).toHaveBeenCalledWith(response!.result!.surfaceId);
      expect(leafCount()).toBe(1);
      await act(async () => {
        window.dispatchEvent(new Event('pagehide'));
      });
      await flush();
      await flush();
      const saved = fake.getState() as { doors?: Array<{ id: string }> } | null;
      expect(saved?.doors?.map((door) => door.id)).toEqual(['surface:7', response!.result!.surfaceId]);
    } finally {
      getTerminalSpy.mockRestore();
    }
  });

  it.each([
    { line: 'dor open a.md', explicitSurface: false, status: 'takeover' },
    { line: 'claude', explicitSurface: false, status: 'created' },
    { line: 'dor open --from surface:self a.md', explicitSurface: true, status: 'created' },
    // A link in the terminal's output, though the reported command is a typed `dor`.
    { line: 'dor open a.md', explicitSurface: false, status: 'created', terminalLink: true },
  ])('dispatches open through the user host with $status placement for $line', async ({ line, explicitSurface, status, terminalLink }) => {
    const controller = new AbortController();
    let toolId: string | undefined;
    const typed: string[] = [];
    vi.spyOn(terminalStateStore, 'isPaneOscDriven').mockReturnValue(true);
    vi.spyOn(terminalStateStore, 'hasLaunchPrompt').mockReturnValue(true);
    const engine = vi.spyOn(lathWallEngine, 'createLathWallEngine');
    const toolControl = vi.fn(async () => ({ status: 'ok' as const, scope: 'user' as const,
      projectRoot: '/config', path: '/config/dormouse.yml', name: 'viewer', run: ['view', '/repo/a.md'],
      key: ['/repo/a.md'], render: 'iframe' as const, port: 'auto' as const, warnings: [] }));
    Object.assign(fake, { toolControl });
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
      await flush();
      act(() => fake.spawnPty('surface:a'));
      fake.setInputHandler('surface:a', data => typed.push(data));
      terminalRegistry.seedTerminalManualCwd('surface:a', '/repo');
      terminalRegistry.applyTerminalSemanticEvents('surface:a', [
        { type: 'commandLine', commandLine: line },
        { type: 'commandStart', source: 'osc633_boundaries' },
      ]);
      const respond = vi.fn();
      await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
        method: SURFACE_CONTROL_METHODS.tool, surfaceId: 'surface:a', params: { file: 'a.md', cwd: '/repo', ...(explicitSurface ? { surface: 'surface:a' } : {}) }, signal: controller.signal, respond, terminalLink,
      } })));
      await waitUntil(() => respond.mock.calls.length > 0);
      expect(toolControl).toHaveBeenCalledWith({ op: 'open', target: 'a.md', cwd: '/repo', tool: undefined });
      expect(respond).toHaveBeenCalledWith(expect.objectContaining({ ok: true, result: expect.objectContaining({ status }) }));
      toolId = respond.mock.calls[0][0].result.surfaceId;
      expect(typed).toEqual([]);
      if (status === 'takeover') {
        expect(toolId).toBe('surface:a');
        expect(leafCount()).toBe(1);
        act(() => promptBack('surface:a'));
        await waitUntil(() => typed.length > 0);
        expect(typed).toEqual(['view /repo/a.md\r']);
      } else {
        expect(toolId).not.toBe('surface:a');
        expect(leafCount()).toBe(2);
      }
      // This fixture stubs TerminalPane, so report the staged command's startup
      // explicitly before disposing the Wall and its shared launch queue wait.
      act(() => {
        terminalRegistry.seedTerminalManualCwd(toolId!, '/repo');
        reportRunning(toolId!, 'view /repo/a.md');
      });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
      // Only a take-over runs in a shell the host did not spawn for it. The
      // mark is saved, so a resume onto the same shell keeps it (a cold restore
      // drops it: reconnect.test.ts), and it ends with the run.
      const lath = engine.mock.results[0].value as lathWallEngine.LathWallEngine;
      expect(lath.getMeta(toolId!)?.params?.toolSharesCallerShell).toBe(status === 'takeover' ? true : undefined);
      // Either placement keeps the user file that declared the Tool, and the caller's directory.
      expect(lath.getMeta(toolId!)?.params?.toolOrigin).toEqual({ file: '/config/dormouse.yml' });
      expect(lath.getMeta(toolId!)?.params?.toolLaunch).toEqual(terminalLink ? undefined : { cwd: '/repo' });
      if (status === 'takeover') {
        await act(async () => window.dispatchEvent(new Event('pagehide')));
        await flush();
        const saved = fake.getState() as { lathLayout: { leafMeta: Record<string, { component: string; params?: Record<string, unknown> }> } };
        expect(saved.lathLayout.leafMeta[toolId!]).toMatchObject({ component: 'tool' });
        expect(saved.lathLayout.leafMeta[toolId!].params?.toolSharesCallerShell).toBe(true);
        act(() => terminalRegistry.applyTerminalSemanticEvents(toolId!, [{ type: 'commandFinish', exitCode: 0 }, { type: 'promptStart' }]));
        await flush();
        expect(lath.getMeta(toolId!)?.component).toBe('terminal');
        expect(lath.getMeta(toolId!)?.params?.toolSharesCallerShell).toBeUndefined();
      }
    } finally {
      await act(async () => controller.abort());
      fake.clearInputHandler('surface:a');
      if (toolId) {
        pendingShellOpts.delete(toolId);
        act(() => terminalRegistry.removeTerminalPaneState(toolId!));
      }
      act(() => terminalRegistry.removeTerminalPaneState('surface:a'));
    }
  });

  it('reuses a builtin viewer by canonical target without matching same-named project or user Tools', async () => {
    vi.spyOn(terminalStateStore, 'isPaneOscDriven').mockReturnValue(true);
    vi.spyOn(terminalStateStore, 'hasLaunchPrompt').mockReturnValue(true);
    const target = '/repo/docs/readme.md';
    const command = `dor __view-markdown ${target}`;
    const toolControl = vi.fn(async (request: { op: string; global?: boolean }) => ({
      status: 'ok' as const,
      scope: request.op === 'open' ? 'builtin' as const : request.global ? 'user' as const : undefined,
      projectRoot: '/repo', path: '/repo/dormouse.yml', name: 'markdown',
      run: ['dor', '__view-markdown', target], key: [target],
      render: 'iframe' as const, port: 'announced' as const, warnings: [],
      // As an import answers: the user file importing it, and its name in `path`.
      ...(request.op !== 'open' && request.global ? { entry: 'viewer', importedBy: '/config/dormouse.yml' } : {}),
    }));
    Object.assign(fake, { toolControl });
    const ids: string[] = [];
    const requestTool = async (params: Record<string, unknown>) => {
      const respond = vi.fn();
      await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
        method: SURFACE_CONTROL_METHODS.tool, surfaceId: 'surface:a', params: { cwd: '/repo', ...params }, respond,
      } })));
      await waitUntil(() => respond.mock.calls.length > 0);
      const response = respond.mock.calls[0][0];
      expect(response.ok).toBe(true);
      return response.result as { status: string; surfaceId: string };
    };
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
      await flush();
      for (const params of [{ name: 'markdown' }, { name: 'markdown', global: true }, { file: 'docs/readme.md' }]) {
        const result = await requestTool(params);
        expect(result.status).toBe('created');
        ids.push(result.surfaceId);
        act(() => {
          terminalRegistry.seedTerminalManualCwd(result.surfaceId, '/repo');
          reportRunning(result.surfaceId, command);
        });
      }
      expect(new Set(ids).size).toBe(3);
      expect(leafCount()).toBe(4);
      // A project and a user Tool keep the file the host answered; a built-in
      // keeps none, whatever path its answer carries.
      const listed = await new Promise<Array<Record<string, unknown>>>(resolve => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
          method: SURFACE_CONTROL_METHODS.list, params: {}, respond: (response: { result: { surfaces: Array<Record<string, unknown>> } }) => resolve(response.result.surfaces),
        } }));
      });
      expect(ids.map(id => {
        const row = listed.find(surface => surface.id === id)!;
        return [row.toolName, row.toolScope, row.toolOrigin];
      })).toEqual([
        ['markdown', 'project', { file: '/repo/dormouse.yml' }],
        ['markdown', 'user', { file: '/repo/dormouse.yml', entry: 'viewer', importedBy: '/config/dormouse.yml' }],
        ['markdown', 'builtin', undefined],
      ]);
      expect(listed.find(surface => surface.id === 'surface:a')).not.toHaveProperty('toolName');

      // Host resolution gives both spellings the same canonical document key.
      const reused = await requestTool({ file: './docs/../docs/readme.md' });
      expect(toolControl).toHaveBeenLastCalledWith({ op: 'open', target: './docs/../docs/readme.md', cwd: '/repo', tool: undefined });
      expect(reused).toMatchObject({ status: 'existing', surfaceId: ids[2] });
      expect(leafCount()).toBe(4);
    } finally {
      act(() => ids.forEach(id => terminalRegistry.removeTerminalPaneState(id)));
    }
  });

  it('calls the host toolControl as a method, which an adapter may need for `this`', async () => {
    Object.assign(fake, {
      async toolControl(this: unknown) {
        if (this !== fake) throw new Error('toolControl called detached');
        return { status: 'no-file' as const };
      },
    });
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
    await flush();
    const respond = vi.fn();
    await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
      method: SURFACE_CONTROL_METHODS.tool, params: { name: 'viewer', cwd: '/repo' }, respond,
    } })));
    await waitUntil(() => respond.mock.calls.length > 0);
    expect(respond).toHaveBeenCalledWith({ ok: false, error: "no dormouse.yml found in '/repo' or any parent directory" });
  });

  it('retries failed post-grant lookup without recording permission again', async () => {
    let calls = 0;
    const toolControl = vi.fn(async (request: { op: string }) => {
      if (request.op === 'trust') return { status: 'trust-recorded' };
      const common = { projectRoot: '/repo', path: '/repo/dormouse.yml', name: 'viewer', run: ['view', '/repo/file.md'] };
      if (calls++ === 0) return { ...common, status: 'untrusted', upstreamUrl: null, warnings: [] };
      if (calls === 2) return { status: 'error', message: 'The selected file is missing' };
      return { ...common, status: 'ok', render: 'iframe', port: 'auto', key: null, warnings: [] };
    });
    Object.assign(fake, { toolControl });
    const engine = vi.spyOn(lathWallEngine, 'createLathWallEngine');
    vi.spyOn(fake, 'writePty');
    let id: string | undefined;
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
      await flush();
      const respond = vi.fn();
      await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
        method: SURFACE_CONTROL_METHODS.tool, params: { name: 'viewer', cwd: '/repo', args: ['file.md'] }, respond,
      } })));
      id = respond.mock.calls[0][0].result.surfaceId;
      const allow = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Always allow for folder'))!;
      await act(async () => allow.click());
      await flush();
      expect(container.querySelector('[role="alert"]')?.textContent).toBe('The selected file is missing');
      expect(container.querySelector(`[data-lath-leaf="${id}"]`)).not.toBeNull();
      expect(container.querySelector(`[data-session-id="${id}"]`)).toBeNull();
      const pane = container.querySelector(`[data-lath-leaf="${id}"]`)!;
      expect(pane.textContent).toContain('Permission is saved');
      expect(pane.textContent).not.toContain('Always allow');
      expect(pane.textContent).not.toContain('Declining records nothing');
      expect([...pane.querySelectorAll('button')].some(button => button.textContent === 'Close')).toBe(true);
      const retry = [...pane.querySelectorAll('button')].find(button => button.textContent === 'Retry')!;
      await act(async () => retry.click());
      await flush();
      expect(toolControl.mock.calls.filter(([request]) => request.op === 'trust')).toHaveLength(1);
      expect(toolControl.mock.calls.filter(([request]) => request.op === 'lookup')).toHaveLength(3);
      expect(container.querySelector(`[data-session-id="${id}"]`)).not.toBeNull();
      expect(container.querySelector('[role="alert"]')).toBeNull();
      await waitUntil(() => typedInto(id!).length > 0);
      expect(typedInto(id!)).toEqual(['view /repo/file.md']);
      expect((engine.mock.results[0].value as lathWallEngine.LathWallEngine).getMeta(id!)?.params).toMatchObject({
        toolOrigin: { file: '/repo/dormouse.yml' }, toolLaunch: { cwd: '/repo', args: ['file.md'] } });
      act(() => {
        terminalRegistry.seedTerminalManualCwd(id!, '/repo');
        reportRunning(id!, 'view /repo/file.md');
      });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
    } finally {
      if (id) { pendingShellOpts.delete(id); act(() => terminalRegistry.removeTerminalPaneState(id!)); }
    }
  });

  it('leaves an approved Tool whose line is never written a plain terminal', async () => {
    const toolControl = vi.fn(async (request: { op: string }) => {
      if (request.op === 'trust') return { status: 'trust-recorded' };
      const common = { projectRoot: '/repo', path: '/repo/dormouse.yml', name: 'viewer', run: ['view', '/repo/file.md'] };
      return toolControl.mock.calls.length === 1 ? { ...common, status: 'untrusted', upstreamUrl: null, warnings: [] }
        : { ...common, status: 'ok', render: 'iframe', port: 'auto', key: null, warnings: [] };
    });
    Object.assign(fake, { toolControl });
    const engine = vi.spyOn(lathWallEngine, 'createLathWallEngine');
    const mint = vi.spyOn(fake, 'mintToolLaunch').mockResolvedValue(null);
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
    await flush();
    const respond = vi.fn();
    await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
      method: SURFACE_CONTROL_METHODS.tool, params: { name: 'viewer', cwd: '/repo', args: ['file.md'] }, respond,
    } })));
    const id: string = respond.mock.calls[0][0].result.surfaceId;
    const allow = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Always allow for folder'))!;
    await act(async () => allow.click());
    await waitUntil(() => mint.mock.calls.length > 0);
    await flush();
    expect((engine.mock.results[0].value as lathWallEngine.LathWallEngine).getMeta(id)?.component).toBe('terminal');
    pendingShellOpts.delete(id);
    act(() => terminalRegistry.removeTerminalPaneState(id));
  });

  it.each(['error', 'missing', 'throws'] as const)('keeps approval choices and stops before lookup when recording trust %s', async failure => {
    const toolControl = vi.fn(async (request: { op: string }) => {
      if (request.op === 'trust') {
        if (failure === 'throws') throw new Error('Permission storage is unavailable');
        return failure === 'missing' ? undefined : { status: 'error', message: 'Permission storage is unavailable' };
      }
      return { status: 'untrusted', projectRoot: '/repo', path: '/repo/dormouse.yml', name: 'viewer', run: 'view', upstreamUrl: 'https://example.com/repo.git', warnings: [] };
    });
    Object.assign(fake, { toolControl });
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
    await flush();
    const respond = vi.fn();
    await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
      method: SURFACE_CONTROL_METHODS.tool, params: { name: 'viewer', cwd: '/repo' }, respond,
    } })));
    const id = respond.mock.calls[0][0].result.surfaceId;
    const allow = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Always allow for folder'))!;
    await act(async () => allow.click());
    await flush();
    expect(toolControl.mock.calls.filter(([request]) => request.op === 'lookup')).toHaveLength(1);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(failure === 'missing' ? 'could not be saved' : 'Permission storage is unavailable');
    expect(container.textContent).toContain('Always allow for upstream');
    expect(container.textContent).toContain('Always allow for folder');
    expect(container.textContent).not.toContain('Permission is saved');
    expect(container.querySelector(`[data-session-id="${id}"]`)).toBeNull();
    expect(pendingShellOpts.has(id)).toBe(false);
  });

  it('keeps pending file inputs distinct and quotes argv after approval', async () => {
    let trusted = false;
    const toolControl = vi.fn(async (request: { op: string; args?: string[] }) => {
      if (request.op === 'trust') { trusted = true; return { status: 'trust-recorded' as const }; }
      const common = { projectRoot: '/repo', path: '/repo/dormouse.yml', name: 'viewer', run: ['view', ...(request.args ?? [])] };
      return trusted ? { ...common, status: 'ok' as const, render: 'iframe' as const, port: 'auto' as const, key: request.args ?? [], warnings: [] }
        : { ...common, status: 'untrusted' as const, upstreamUrl: null, warnings: [] };
    });
    Object.assign(fake, { toolControl });
    vi.spyOn(fake, 'writePty');
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
    await flush();
    const ids: string[] = [];
    for (const [cwd, target] of [['/repo', 'a b;$(bad).md'], ['/repo', 'second.md'], ['/repo', 'a b;$(bad).md'], ['/repo/subdir', 'a b;$(bad).md']]) {
      const respond = vi.fn();
      await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
        method: SURFACE_CONTROL_METHODS.tool, params: { name: 'viewer', cwd, args: [target] }, respond,
      } })));
      ids.push(respond.mock.calls[0][0].result.surfaceId);
    }
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids[2]).toBe(ids[0]);
    expect(ids[3]).not.toBe(ids[0]);
    const allow = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Always allow for folder'))!;
    await act(async () => allow.click());
    await flush();
    expect(toolControl).toHaveBeenLastCalledWith({ op: 'lookup', name: 'viewer', cwd: '/repo', args: ['a b;$(bad).md'] });
    await waitUntil(() => typedInto(ids[0]).length > 0);
    expect(typedInto(ids[0])).toEqual(["view 'a b;$(bad).md'"]);
    act(() => {
      terminalRegistry.seedTerminalManualCwd(ids[0], '/repo');
      reportRunning(ids[0], "view 'a b;$(bad).md'");
    });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
    await act(async () => window.dispatchEvent(new Event('pagehide')));
    await flush();
    expect((fake.getState() as PersistedSession).panes.find(pane => pane.id === ids[0])?.tool?.argv).toEqual(['view', 'a b;$(bad).md']);
    ids.forEach(id => pendingShellOpts.delete(id));
    act(() => ids.forEach(id => terminalRegistry.removeTerminalPaneState(id)));
  });

  it.each([false, true])('serializes a newly created Tool until startup, including completion before waiting (%s)', async finishesBeforeWait => {
    const controller = new AbortController();
    const command = 'pnpm storybook';
    let id: string | undefined;
    const toolControl = vi.fn(async (request: { name?: string }) => request.name === 'probe'
      ? { status: 'error', message: 'probe reached lookup' }
      : { status: 'ok', name: 'storybook', projectRoot: '/repo', path: '/repo/dormouse.yml', run: command, render: 'iframe', port: 'announced', key: ['/repo'], warnings: [] });
    Object.assign(fake, { toolControl });
    vi.spyOn(terminalStateStore, 'isPaneOscDriven').mockReturnValue(true);
    vi.spyOn(terminalStateStore, 'hasLaunchPrompt').mockReturnValue(true);
    const write = vi.spyOn(fake, 'writePty');
    const reportStart = (toolId: string) => {
      terminalRegistry.seedTerminalManualCwd(toolId, '/repo');
      terminalRegistry.applyTerminalSemanticEvents(toolId, [{ type: 'commandLine', commandLine: command }, { type: 'commandStart', source: 'osc633_boundaries' }]);
    };
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
      await flush();
      const first = vi.fn((response: { result?: { surfaceId: string } }) => {
        id = response.result?.surfaceId;
        if (finishesBeforeWait && id) {
          reportStart(id);
          terminalRegistry.applyTerminalSemanticEvents(id, [{ type: 'commandFinish', exitCode: 0 }, { type: 'promptStart' }]);
        }
      });
      await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
        method: SURFACE_CONTROL_METHODS.tool, surfaceId: 'surface:a', params: { name: 'storybook', cwd: '/repo' }, signal: controller.signal, respond: first,
      } })));
      await flush();
      expect(first).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ status: 'created', commandState: 'unconfirmed' }) }));
      const second = vi.fn();
      await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
        method: SURFACE_CONTROL_METHODS.tool, surfaceId: 'surface:a', params: { name: finishesBeforeWait ? 'probe' : 'storybook', cwd: '/repo' }, signal: controller.signal, respond: second,
      } })));
      if (!finishesBeforeWait) {
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
        expect(toolControl).toHaveBeenCalledTimes(1);
        expect(second).not.toHaveBeenCalled();
        // The launch line, typed before `created` answered.
        expect(write).toHaveBeenCalledTimes(1);
        act(() => reportStart(id!));
      }
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
      expect(second).toHaveBeenCalledWith(finishesBeforeWait ? { ok: false, error: 'probe reached lookup' }
        : expect.objectContaining({ result: expect.objectContaining({ status: 'existing', surfaceId: id }) }));
      expect(toolControl).toHaveBeenCalledTimes(2);
      expect(write).toHaveBeenCalledTimes(1);
      expect(leafCount()).toBe(2);
    } finally {
      await act(async () => { controller.abort(); await new Promise(resolve => setTimeout(resolve, 125)); });
      if (id) {
        pendingShellOpts.delete(id);
        act(() => terminalRegistry.removeTerminalPaneState(id!));
      }
    }
  });

  it('moves the selection ring from a terminal to a pending Tool approval', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const left = this.dataset.lathLeaf === 'surface:a' ? 100 : 500;
      return { x: left, y: 40, left, top: 40, right: left + 300, bottom: 240, width: 300, height: 200, toJSON() {} };
    });
    (fake as FakePtyAdapter & Pick<PlatformAdapter, 'toolControl'>).toolControl = vi.fn(async () => ({
      status: 'untrusted' as const, projectRoot: '/repo', path: '/repo/dormouse.yml',
      name: 'storybook', run: 'pnpm storybook', upstreamUrl: null,
      warnings: [],
    }));
    const ring = () => container.querySelector('[data-ring="outline"]')?.closest('svg')?.parentElement;
    await act(async () => { root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />); });
    await flush();
    expect(ring()?.style.left).toBe('96px');
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: {
          method: SURFACE_CONTROL_METHODS.tool,
          params: { name: 'storybook', cwd: '/repo', minimized: false, fresh: false },
          respond: vi.fn(),
        },
      }));
    });
    await flush();
    expect(container.textContent).toContain('Always allow for folder');
    const approvalHeader = container.querySelector<HTMLElement>('[data-lath-leaf]:not([data-lath-leaf="surface:a"]) .lath-leaf-header > div');
    expect(approvalHeader).not.toBeNull();
    await act(async () => { approvalHeader!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    await flush();
    expect(ring()?.style.left).toBe('496px');
  });

  it.each(['', ' \t\n'])('shows a useful fallback for a blank grant failure (%j)', async message => {
    const toolControl = vi.fn(async (request: { op: string }) => request.op === 'trust'
      ? { status: 'error', message }
      : { status: 'untrusted', projectRoot: '/repo', path: '/repo/dormouse.yml', name: 'storybook', run: 'pnpm storybook', upstreamUrl: null, warnings: [] });
    Object.assign(fake, { toolControl });
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
    await flush();
    const respond = vi.fn();
    await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
      method: SURFACE_CONTROL_METHODS.tool, params: { name: 'storybook', cwd: '/repo' }, respond,
    } })));
    const id = respond.mock.calls[0][0].result.surfaceId;
    const allow = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Always allow for folder'))!;
    await act(async () => allow.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('The Tool permission could not be saved. Try allowing it again.');
    expect(container.querySelector(`[data-session-id="${id}"]`)).toBeNull();
    expect(toolControl.mock.calls.filter(([request]) => request.op === 'lookup')).toHaveLength(1);
  });

  it.each(['read error', 'unknown tool'])('retains a failed post-grant lookup with retry and quiet stale completion (%s)', async failure => {
    const untrusted = { status: 'untrusted', projectRoot: '/repo', path: '/repo/dormouse.yml', name: 'storybook', run: 'pnpm storybook', upstreamUrl: null, warnings: [] };
    const failed = failure === 'read error'
    ? { status: 'error', message: 'configuration temporarily unreadable' }
    : { status: 'unknown-tool', projectRoot: '/repo', path: '/repo/dormouse.yml', names: [] };
    const toolControl = vi.fn(async (request: { op: string }) => request.op === 'trust'
    ? { status: 'trust-recorded' } : toolControl.mock.calls.length === 1 ? untrusted : failed);
    Object.assign(fake, { toolControl });
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
    await flush();
    const respond = vi.fn();
    await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
      method: SURFACE_CONTROL_METHODS.tool, params: { name: 'storybook', cwd: '/repo' }, respond,
    } })));
    const id = respond.mock.calls[0][0].result.surfaceId;
    const allow = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Always allow for folder'))!;
    await act(async () => allow.click());
    await flush();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(failure === 'read error'
      ? 'configuration temporarily unreadable' : 'The Tool is no longer available. Check its configuration and try again.');
    expect(container.querySelector(`[data-lath-leaf="${id}"]`)).not.toBeNull();
    expect(container.querySelector(`[data-session-id="${id}"]`)).toBeNull();
    expect(pendingShellOpts.has(id)).toBe(false);

    const retry = Promise.withResolvers<typeof failed>();
    toolControl.mockImplementation(async request => request.op === 'trust' ? { status: 'trust-recorded' } : retry.promise);
    await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === 'Retry')!.click());
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(toolControl.mock.calls.filter(([request]) => request.op === 'lookup')).toHaveLength(3);
    expect(toolControl.mock.calls.filter(([request]) => request.op === 'trust')).toHaveLength(1);
    const decline = [...container.querySelectorAll('button')].find(button => button.textContent === 'Close')!;
    await act(async () => decline.click());
    await flush();
    await act(async () => retry.resolve(failed));
    await flush();
    expect(container.querySelector(`[data-lath-leaf="${id}"]`)).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(pendingShellOpts.has(id)).toBe(false);
  });

  it.each([true, false])('keeps a tool deferred until trust succeeds (%s), lookup and shell staging finish', async grantSucceeds => {
    let toolId: string | undefined;
    vi.spyOn(fake, 'writePty');
    // Running once its line is written.
    vi.spyOn(terminalStateStore, 'getTerminalPaneState').mockImplementation(id => {
      const cwd = { path: '/repo', pathKind: 'posix', isRemote: false, source: 'osc633', updatedAt: 0 } as const;
      return createTerminalPaneState({ cwd, currentCommand: id === toolId && typedInto(id).length > 0 ? {
        id: 'approved-run', rawCommandLine: 'pnpm storybook', displayCommand: 'pnpm storybook',
        cwdAtStart: cwd, startedAt: 0, source: 'osc633_E',
      } : null });
    });
    const trustGate = Promise.withResolvers<{ status: 'trust-recorded' } | { status: 'error'; message: string }>();
    const resolvedGate = Promise.withResolvers<{
      status: 'ok';
      projectRoot: string;
      path: string;
      name: string;
      run: string;
      render: 'iframe';
      port: 'announced';
      key: null;
      warnings: string[];
    }>();
    const toolControl = vi.fn((request: ToolHostRequest): Promise<ToolControlResult> => {
      if (request.op === 'trust') return trustGate.promise;
      if (toolControl.mock.calls.length === 1) {
        return Promise.resolve({
          status: 'untrusted' as const,
          projectRoot: '/repo',
          path: '/repo/dormouse.yml',
          name: 'storybook',
          run: 'pnpm storybook',
          upstreamUrl: null,
          warnings: [],
        });
      }
      return resolvedGate.promise;
    });
    (fake as FakePtyAdapter & Pick<PlatformAdapter, 'toolControl'>).toolControl = toolControl;

    try {
      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
      });
      await flush();

      let response: { ok: boolean; result?: { surfaceId: string } } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.tool,
            params: { name: 'storybook', cwd: '/repo', minimized: false, fresh: false },
            respond: (result: typeof response) => { response = result; },
          },
        }));
      });
      await flush();
      expect(response?.ok).toBe(true);
      toolId = response!.result!.surfaceId;
      expect(container.querySelector(`[data-session-id="${toolId}"]`)).toBeNull();

      const allow = Array.from(container.querySelectorAll('button'))
        .find((button) => button.textContent?.includes('Always allow for folder'));
      expect(allow).toBeDefined();
      await act(async () => {
        allow!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        allow!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      expect(toolControl.mock.calls.filter(([request]) => request.op === 'trust')).toHaveLength(1);
      expect(container.querySelector(`[data-session-id="${toolId}"]`)).toBeNull();

      await act(async () => { trustGate.resolve(grantSucceeds ? { status: 'trust-recorded' } : { status: 'error', message: 'grant could not be saved' }); });
      await flush();
      expect(container.querySelector(`[data-session-id="${toolId}"]`)).toBeNull();
      if (!grantSucceeds) {
        expect(toolControl.mock.calls.filter(([request]) => request.op === 'lookup')).toHaveLength(1);
        expect(container.querySelector(`[data-lath-leaf="${toolId}"]`)).not.toBeNull();
        expect(pendingShellOpts.has(toolId)).toBe(false);
        expect(container.querySelector('[role="alert"]')?.textContent).toBe('grant could not be saved');
        // A hidden Workspace can miss a transient notice. Its approval error
        // remains when shown again, well past the old notice interval.
        container.hidden = true;
        vi.useFakeTimers();
        await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
        vi.useRealTimers();
        container.hidden = false;
        expect(container.querySelector('[role="alert"]')?.textContent).toBe('grant could not be saved');

        const retryGate = Promise.withResolvers<{ status: 'error'; message: string }>();
        toolControl.mockImplementation(() => retryGate.promise);
        await act(async () => { allow!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        expect(toolControl.mock.calls.filter(([request]) => request.op === 'trust')).toHaveLength(2);
        expect(container.querySelector('[role="alert"]')).toBeNull();
        expect(container.querySelector(`[data-session-id="${toolId}"]`)).toBeNull();

        await act(async () => { retryGate.resolve({ status: 'error', message: 'retry grant failed' }); });
        expect(container.querySelector('[role="alert"]')?.textContent).toBe('retry grant failed');

        const staleGate = Promise.withResolvers<{ status: 'error'; message: string }>();
        toolControl.mockImplementation(() => staleGate.promise);
        await act(async () => { allow!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        expect(container.querySelector('[role="alert"]')).toBeNull();
        const decline = Array.from(container.querySelectorAll('button'))
          .find(button => button.textContent === 'Disallow and close');
        await act(async () => { decline!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        await flush();
        await act(async () => { staleGate.resolve({ status: 'error', message: 'late rejected grant' }); });
        await flush();
        expect(container.querySelector(`[data-lath-leaf="${toolId}"]`)).toBeNull();
        expect(container.textContent).not.toContain('late rejected grant');
        expect(pendingShellOpts.has(toolId)).toBe(false);
        return;
      }

      await act(async () => {
        resolvedGate.resolve({
          status: 'ok',
          projectRoot: '/repo',
          path: '/repo/dormouse.yml',
          name: 'storybook',
          run: 'pnpm storybook',
          render: 'iframe',
          port: 'announced',
          key: null,
          warnings: [],
        });
      });
      await flush();
      expect(container.querySelector(`[data-session-id="${toolId}"]`)).not.toBeNull();
      expect(pendingShellOpts.get(toolId)?.untouched).toBe(false);
      await waitUntil(() => typedInto(toolId!).length > 0);
    } finally {
      vi.useRealTimers();
      if (toolId) pendingShellOpts.delete(toolId);
    }
  });

  it.each([false, true])('starts an approved tool before deferred minimize and never resurrects approval after a PTY creation error (%s)', async failAfterSpawn => {
    let toolId: string | undefined;
    vi.spyOn(fake, 'writePty');
    // Running once its line is written.
    vi.spyOn(terminalStateStore, 'getTerminalPaneState').mockImplementation(id => {
      const cwd = { path: '/repo', pathKind: 'posix', isRemote: false, source: 'osc633', updatedAt: 0 } as const;
      return createTerminalPaneState({ cwd, currentCommand: id === toolId && typedInto(id).length > 0 ? {
        id: 'approved-run', rawCommandLine: 'pnpm storybook', displayCommand: 'pnpm storybook',
        cwdAtStart: cwd, startedAt: 0, source: 'osc633_E',
      } : null });
    });
    let consumedOpts: (typeof pendingShellOpts extends Map<string, infer T> ? T : never) | undefined;
    const getTerminalSpy = vi.spyOn(terminalRegistry, 'getOrCreateTerminal').mockImplementation((id) => {
      consumedOpts = pendingShellOpts.get(id);
      pendingShellOpts.delete(id);
      fake.spawnPty(id);
      if (failAfterSpawn) throw new Error('PTY setup failed after spawning');
      return {} as ReturnType<typeof terminalRegistry.getOrCreateTerminal>;
    });
    let lookupCount = 0;
    const toolControl = vi.fn(async (request: ToolHostRequest): Promise<ToolControlResult> => {
      if (request.op === 'trust') return { status: 'trust-recorded' as const };
      lookupCount += 1;
      if (lookupCount === 1) {
        return {
          status: 'untrusted' as const,
          projectRoot: '/repo',
          path: '/repo/dormouse.yml',
          name: 'storybook',
          run: 'pnpm storybook',
          upstreamUrl: null,
          warnings: [],
        };
      }
      return okToolLookup(null);
    });
    (fake as FakePtyAdapter & Pick<PlatformAdapter, 'toolControl'>).toolControl = toolControl;

    try {
      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
      });
      await flush();

      let response: { ok: boolean; result?: { surfaceId: string } } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.tool,
            params: { name: 'storybook', cwd: '/repo', minimized: true, fresh: false },
            respond: (result: typeof response) => { response = result; },
          },
        }));
      });
      await flush();
      toolId = response!.result!.surfaceId;
      expect(fake.hasPty(toolId)).toBe(false);

      const allow = Array.from(container.querySelectorAll('button'))
        .find((button) => button.textContent?.includes('Always allow for folder'))!;
      await act(async () => { allow.click(); });
      await flush();

      expect(fake.hasPty(toolId)).toBe(true);
      expect(getTerminalSpy).toHaveBeenCalledWith(toolId);
      expect(consumedOpts).toMatchObject({ cwd: '/repo', untouched: false });
      expect(pendingShellOpts.has(toolId)).toBe(false);
      expect(container.textContent).not.toContain('Always allow');
      expect(container.querySelector('[role="alert"]')).toBeNull();
      if (failAfterSpawn) {
        expect(container.querySelector(`[data-session-id="${toolId}"]`)).not.toBeNull();
        expect(container.querySelector(`[data-door-id="${toolId}"]`)).toBeNull();
      } else {
        expect(container.querySelector(`[data-door-id="${toolId}"]`)).not.toBeNull();
        expect(container.querySelector(`[data-lath-leaf="${toolId}"]`)?.hasAttribute('data-lath-parked')).toBe(true);
      }
    } finally {
      const spawned = toolId;
      if (spawned && fake.hasPty(spawned)) act(() => fake.killPty(spawned));
      getTerminalSpy.mockRestore();
    }
  });

  it('reveals a pending approval created against a minimized reference', async () => {
    (fake as FakePtyAdapter & Pick<PlatformAdapter, 'toolControl'>).toolControl = vi.fn(async () => ({
      status: 'untrusted' as const,
      projectRoot: '/repo',
      path: '/repo/dormouse.yml',
      name: 'storybook',
      run: 'pnpm storybook',
      upstreamUrl: null,
      warnings: [],
    }));

    await act(async () => {
      root.render(
        <Wall
          initialPaneIds={['surface:a']}
          initialDoors={[{ id: 'surface:reference-door', title: 'Reference' }]}
          initialMode="command"
        />,
      );
    });
    await flush();

    let response: { ok: boolean; result?: { surfaceId: string; minimized: boolean } } | undefined;
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: {
          method: SURFACE_CONTROL_METHODS.tool,
          params: {
            name: 'storybook',
            cwd: '/repo',
            surface: 'surface:reference-door',
            minimized: false,
            fresh: false,
          },
          respond: (result: typeof response) => { response = result; },
        },
      }));
    });
    await flush();

    expect(response).toMatchObject({ ok: true, result: { minimized: false } });
    const toolId = response!.result!.surfaceId;
    expect(container.querySelector(`[data-door-id="${toolId}"]`)).toBeNull();
    expect(container.querySelector(`[data-lath-leaf="${toolId}"]`)?.hasAttribute('data-lath-parked')).toBe(false);
    expect(container.textContent).toContain('Always allow for folder');
  });

  it('reports a reused pending tool as visible after reattaching it', async () => {
    const toolId = 'pending-tool-door';
    (fake as FakePtyAdapter & Pick<PlatformAdapter, 'toolControl'>).toolControl = vi.fn(async () => ({
      status: 'untrusted' as const,
      projectRoot: '/repo',
      path: '/repo/dormouse.yml',
      name: 'storybook',
      run: 'pnpm storybook',
      upstreamUrl: null,
      warnings: [],
    }));

    await act(async () => {
      root.render(
        <Wall
          initialPaneIds={['surface:a']}
          initialDoors={[{
            id: toolId,
            title: 'storybook',
            component: 'tool',
            tabComponent: 'tool',
            params: {
              surfaceType: 'tool',
              command: 'pnpm storybook',
              cwd: '/repo',
              toolName: 'storybook',
              toolPending: {
                name: 'storybook',
                run: 'pnpm storybook',
                path: '/repo/dormouse.yml',
                projectRoot: '/repo',
                cwd: '/repo',
                minimized: false,
                upstreamUrl: null,
              },
            },
          }]}
          initialMode="command"
        />,
      );
    });
    await flush();
    expect(container.querySelector(`[data-door-id="${toolId}"]`)).not.toBeNull();

    let response: { ok: boolean; result?: { status: string; surfaceId: string; minimized: boolean } } | undefined;
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: {
          method: SURFACE_CONTROL_METHODS.tool,
          params: { name: 'storybook', cwd: '/repo', minimized: false, fresh: false },
          respond: (result: typeof response) => { response = result; },
        },
      }));
    });
    await flush();

    expect(response).toMatchObject({
      ok: true,
      result: { status: 'pending', commandState: 'awaiting_approval', surfaceId: toolId, minimized: false },
    });
    expect(container.querySelector(`[data-door-id="${toolId}"]`)).toBeNull();
    expect(container.querySelector(`[data-lath-leaf="${toolId}"]`)).not.toBeNull();
  });

  it.each([true, false])('accepts a newly completed keyed Tool restart without mistaking old or unrelated completions (%s)', async completesDuringWrite => {
    const id = 'short-tool';
    const command = 'pnpm storybook';
    const controller = new AbortController();
    const typed: string[] = [];
    Object.assign(fake, { toolControl: vi.fn(async () => okToolLookup(['/repo'])) });
    const finish = (line: string) => {
      reportRunning(id, line);
      terminalRegistry.applyTerminalSemanticEvents(id, [{ type: 'commandFinish', exitCode: 0 }, { type: 'promptStart' }]);
    };
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialDoors={[{
        id, title: 'storybook', component: 'tool', tabComponent: 'tool',
        params: { surfaceType: 'tool', command, cwd: '/repo', toolName: 'storybook', toolKey: ['storybook', '/repo'], toolRender: 'iframe', toolPort: 'announced' },
      }]} />));
      await flush();
      act(() => {
        fake.spawnPty(id);
        terminalRegistry.seedTerminalManualCwd(id, '/repo');
        // An idle keyed match lasts only while the host replaces its run
        // (docs/specs/dor-tool.md -> Run end): seed one mid-replacement.
        reportRunning(id, command);
        holdForHostInterrupt(id);
        terminalRegistry.applyTerminalSemanticEvents(id, [{ type: 'commandFinish', exitCode: 0 }, { type: 'promptStart' }]);
      });
      const oldRun = terminalRegistry.getTerminalPaneState(id).lastCommand!.id;
      fake.setInputHandler(id, data => {
        typed.push(data);
        if (completesDuringWrite && data === `${command}\r`) finish(command);
      });
      const respond = vi.fn();
      await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
        method: SURFACE_CONTROL_METHODS.tool, surfaceId: 'surface:a', params: { name: 'storybook', cwd: '/repo' }, signal: controller.signal, respond,
      } })));
      if (!completesDuringWrite) {
        await waitUntil(() => typed.includes(`${command}\r`));
        expect(terminalRegistry.getTerminalPaneState(id).lastCommand!.id).toBe(oldRun);
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
        expect(respond).not.toHaveBeenCalled();
        act(() => finish('echo unrelated'));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
        expect(respond).not.toHaveBeenCalled();
        act(() => finish(command));
      }
      await waitUntil(() => respond.mock.calls.length > 0);
      expect(respond).toHaveBeenCalledWith(expect.objectContaining({ ok: true, result: expect.objectContaining({ status: 'adopted', commandState: 'ended', surfaceId: id }) }));
      expect(typed).toEqual(['\x03', `${command}\r`]);
      expect(terminalRegistry.getTerminalPaneState(id).currentCommand).toBeNull();
      expect(terminalRegistry.getTerminalPaneState(id).lastCommand!.id).not.toBe(oldRun);
    } finally {
      await act(async () => { controller.abort(); await new Promise(resolve => setTimeout(resolve, 125)); });
      fake.clearInputHandler(id);
      act(() => terminalRegistry.removeTerminalPaneState(id));
      _resetRunHoldsForTesting();
    }
  });

  // docs/specs/dor-cli.md -> "Focus intent": a CLI request focuses only with
  // --focus, even typed alone at the caller's prompt; the webview's own
  // requests, which send no focus, keep focusing what they reveal.
  it.each([
    { line: 'dor tool storybook', focus: false, focused: false },
    { line: 'claude', focus: true, focused: true },
    { line: 'claude', focus: undefined, focused: true },
  ])('reveals a minimized Tool from $line with focus $focus: focused $focused', async ({ line, focus, focused }) => {
    const toolId = 'surface:tool-door';
    terminalRegistry.applyTerminalSemanticEvents(toolId, [
      // The match runs in its own directory, not the caller's: the response has
      // to name that one (docs/specs/dor-tool.md -> Identity and dedupe).
      { type: 'cwd', cwd: terminalRegistry.cwdFromOsc633('/repo/packages/ui')! },
      { type: 'commandLine', commandLine: 'pnpm storybook' },
      { type: 'commandStart' },
    ]);
    (fake as FakePtyAdapter & Pick<PlatformAdapter, 'toolControl'>).toolControl = vi.fn(async () => okToolLookup(['/repo']));

    try {
      await act(async () => {
        root.render(
          <Wall
            initialPaneIds={['surface:a']}
            initialDoors={[{
              id: toolId,
              title: 'storybook',
              component: 'tool',
              tabComponent: 'tool',
              params: {
                surfaceType: 'tool',
                command: 'pnpm storybook',
                cwd: '/repo',
                toolName: 'storybook',
                toolRender: 'iframe',
                toolPort: 'announced',
                toolKey: ['storybook', '/repo'],
              },
            }]}
            initialMode="command"
          />,
        );
      });
      await flush();
      expect(container.querySelector(`[data-door-id="${toolId}"]`)).not.toBeNull();
      reportRunning('surface:a', line);

      let response: { ok: boolean; result?: { status: string; surfaceId: string; minimized: boolean; cwd: string } } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.tool,
            surfaceId: 'surface:a',
            params: { name: 'storybook', cwd: '/repo', minimized: false, fresh: false, ...(focus === undefined ? {} : { focus }) },
            respond: (result: typeof response) => { response = result; },
          },
        }));
      });
      await flush();

      expect(container.querySelector(`[data-lath-leaf="${toolId}"] [data-focused="true"]`) !== null).toBe(focused);
      expect(response).toMatchObject({
        ok: true,
        result: { status: 'existing', surfaceId: toolId, minimized: false, cwd: '/repo/packages/ui' },
      });
      expect(container.querySelector(`[data-door-id="${toolId}"]`)).toBeNull();
      expect(container.querySelector(`[data-lath-leaf="${toolId}"]`)).not.toBeNull();
    } finally {
      act(() => {
        terminalRegistry.removeTerminalPaneState(toolId);
        terminalRegistry.removeTerminalPaneState('surface:a');
      });
    }
  });

  // Pane take-over: `dor tool` typed alone at a prompt runs in that pane rather
  // than splitting (docs/specs/dor-tool.md -> Take-over). The handshake is the
  // point — `dor` is the pane's foreground process when the host answers, so the
  // command may only be typed once its own shell is back at a prompt.
  it.each(['cancelled', 'aux terminal opened', 'cwd changed'] as const)('abandons takeover if the caller becomes %s while returning to its prompt', async (change) => {
    const controller = new AbortController();
    const typed: string[] = [];
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
      await flush();
      act(() => { fake.spawnPty('surface:a'); });
      fake.setInputHandler('surface:a', data => typed.push(data));
      terminalRegistry.seedTerminalManualCwd('surface:a', '/repo');
      reportRunning('surface:a', 'dor tool -- pnpm dev');
      const respond = vi.fn();
      await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
        method: SURFACE_CONTROL_METHODS.tool, surfaceId: 'surface:a',
        params: { command: ['pnpm', 'dev'], cwd: '/repo' }, signal: controller.signal, respond,
      } })));
      await waitUntil(() => respond.mock.calls.length > 0);
      expect(respond).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ status: 'takeover', commandState: 'queued' }) }));
      if (change === 'cancelled') controller.abort();
      if (change === 'aux terminal opened') vi.spyOn(auxTerminals, 'getAux').mockImplementation(id => id === 'surface:a' ? { id: 'surface:aux-a', parentId: 'surface:a' } : undefined);
      if (change === 'cwd changed') terminalRegistry.applyTerminalSemanticEvents('surface:a', [{ type: 'cwd', cwd: terminalRegistry.cwdFromOsc633('/elsewhere')! }]);
      act(() => promptBack('surface:a'));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
      expect(typed).toEqual([]);
      expect(leafCount()).toBe(1);
      await act(async () => window.dispatchEvent(new Event('pagehide')));
      await flush();
      expect((fake.getState() as { panes: Array<{ surfaceType?: string }> }).panes[0]?.surfaceType).not.toBe('tool');
    } finally {
      controller.abort(); fake.clearInputHandler('surface:a');
      act(() => terminalRegistry.removeTerminalPaneState('surface:a'));
    }
  });

  it('preserves dor send event kinds through the adapter', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:4']} />));
    await flush();
    let delivered!: () => void;
    const write = vi.spyOn(fake, 'sendPtyInput').mockImplementation(() => new Promise(resolve => { delivered = resolve; }));
    const respond = vi.fn();
    await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
      method: SURFACE_CONTROL_METHODS.send, params: { surface: 'surface:4', events: [{ text: '/simplify' }, { key: 'enter' }] }, respond,
    } })));
    expect(write.mock.calls).toEqual([['surface:4', [{ kind: 'text', data: '/simplify' }, { kind: 'key', data: '\r' }], undefined]]);
    expect(respond).not.toHaveBeenCalled();
    await act(async () => delivered());
    expect(respond).toHaveBeenCalledWith({
      ok: true, result: { status: 'sent', surfaceId: 'surface:4', inputCount: 2 },
    });
  });

  it('refuses dor send to a Session whose shell exited, writing nothing', async () => {
    registry.set('surface:4', { exited: true } as unknown as TerminalEntry);
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:4']} />));
      await flush();
      const write = vi.spyOn(fake, 'writePty');
      const respond = vi.fn();
      await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
        method: SURFACE_CONTROL_METHODS.send, params: { surface: 'surface:4', events: [{ text: 'ls' }, { key: 'enter' }] }, respond,
      } })));
      expect(write).not.toHaveBeenCalled();
      expect(respond).toHaveBeenCalledWith({ ok: false, error: "surface 'surface:4' has no running shell" });
    } finally {
      registry.delete('surface:4');
    }
  });

  it('counts dor send as input, so a kill of the shell it reached confirms', async () => {
    registry.set('surface:a', { untouched: true, terminal: { focus() {}, blur() {} } } as unknown as TerminalEntry);
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />));
      await flush();
      await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
        method: SURFACE_CONTROL_METHODS.send, params: { surface: 'surface:a', events: [{ text: 'export X=1' }, { key: 'enter' }] }, respond: vi.fn(),
      } })));
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-lath-leaf="surface:a"] button[aria-label="Kill"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      expect(Array.from(document.body.querySelectorAll('h2')).some(h => h.textContent === 'Confirm kill')).toBe(true);
    } finally {
      registry.delete('surface:a');
    }
  });

  it('rejects anonymous Tool argv containing terminal editing controls before launching', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
    await flush();
    const write = vi.spyOn(fake, 'writePty');
    const respond = vi.fn();
    await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
      method: SURFACE_CONTROL_METHODS.tool, surfaceId: 'surface:a',
      params: { command: ['view', '/tmp/\x15printf unwanted\n#'], cwd: '/repo' }, respond,
    } })));
    expect(respond).toHaveBeenCalledWith({ ok: false, error: 'tool arguments cannot contain terminal control characters' });
    expect(write).not.toHaveBeenCalled();
    expect(leafCount()).toBe(1);
  });

  // Each argv quotes safely, but typed into an interactive bash, zsh, or fish
  // its controls act as keys first: two DELs erase the opening quote, Ctrl-C
  // abandons the line, Tab completes.
  const lineEditorArgv = [
    ['echo', 'x\x7f\x7f; touch MARK #'],
    ['echo', "x\x7f\x7f; touch MARK; echo '"],
    ['echo', 'x\x03touch MARK #'],
    ['printf', '%s\n', 'a\tb'],
  ];
  it.each(['/bin/bash', '/bin/zsh', '/opt/homebrew/bin/fish'].flatMap(shell =>
    ([SURFACE_CONTROL_METHODS.split, SURFACE_CONTROL_METHODS.ensure] as const).flatMap(method =>
      lineEditorArgv.map(command => ({ shell, method, command })))),
  )('refuses $method argv $command for $shell before typing it', async ({ shell, method, command }) => {
    vi.spyOn(terminalRegistry, 'getDefaultShellOpts').mockReturnValue({ shell });
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
    await flush();
    const write = vi.spyOn(fake, 'writePty');
    const respond = vi.fn();
    await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
      method, surfaceId: 'surface:a', params: { surface: 'surface:a', command, cwd: '/repo' }, respond,
    } })));
    await flush();
    expect(respond).toHaveBeenCalledWith({ ok: false, error: 'command arguments cannot contain terminal control characters' });
    expect(write).not.toHaveBeenCalled();
    expect(leafCount()).toBe(1);
  });

  it.each([
    // The form cmd, Windows PowerShell, and pwsh all read alike: the caller's
    // prompt may be any of them.
    { kind: 'powershell' as const, defaultShell: '/bin/bash', run: ['program', "it's (1).txt"], command: `program "it's (1).txt"` },
    { kind: 'cmd' as const, defaultShell: '/bin/bash', run: ['program', "it's (1).txt"], command: `program "it's (1).txt"` },
    { kind: 'posix' as const, defaultShell: 'pwsh.exe', run: ['program path', "it's.txt"], command: "'program path' 'it'\\''s.txt'" },
  ])('quotes takeover for the existing $kind Session after changing defaults, and again once its Tool has ended', async ({ kind, defaultShell, run, command }) => {
    const controller = new AbortController();
    const typed: string[] = [];
    vi.spyOn(terminalRegistry, 'getTerminalShellKind').mockImplementation(id => id === 'surface:a' ? kind : null);
    vi.spyOn(terminalRegistry, 'getDefaultShellOpts').mockReturnValue({ shell: defaultShell });
    Object.assign(fake, { toolControl: vi.fn(async () => ({ ...okToolLookup(['/repo']), run })) });
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
      await flush();
      // The shell its host reports starting, whose form the launch is keyed in.
      act(() => fake.spawnPty('surface:a', { shell: { posix: '/bin/zsh', powershell: 'pwsh.exe', cmd: 'cmd.exe' }[kind] }));
      fake.setInputHandler('surface:a', data => typed.push(data));
      terminalRegistry.seedTerminalManualCwd('surface:a', '/repo');
      // An earlier `dor ensure --restart` here left a lapsed hold, which must
      // not end the Tool a takeover makes before its command runs.
      holdForHostInterrupt('surface:a');
      releaseRunHold('surface:a');
      // The first run ends, so the pane is a plain terminal again and the
      // second invocation takes it over afresh (docs/specs/dor-tool.md -> Run end).
      for (const [index, status] of ['takeover', 'takeover'].entries()) {
        act(() => reportRunning('surface:a', 'dor tool storybook'));
        const respond = vi.fn();
        await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
          method: SURFACE_CONTROL_METHODS.tool, surfaceId: 'surface:a',
          params: { name: 'storybook', cwd: '/repo' }, signal: controller.signal, respond,
        } })));
        await waitUntil(() => respond.mock.calls.length > 0);
        expect(respond).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ status, command }) }));
        const before = typed.length;
        // `dor` finishes, as a real shell reports it, and its prompt returns.
        act(() => terminalRegistry.applyTerminalSemanticEvents('surface:a', [{ type: 'commandFinish', exitCode: 0 }, { type: 'promptStart' }]));
        await waitUntil(() => typed.length > before);
        // The bare command, under the run's Tool key in this shell's form.
        const line = typed.at(-1)!.slice(0, -1);
        expect(withoutToolLaunch(line)).toBe(command);
        expect(parseToolLaunchLine(line)).not.toBeNull();
        // A pane-state event before the typed command reports: the takeover
        // has ended nothing yet, lapse or not.
        act(() => terminalRegistry.applyTerminalSemanticEvents('surface:a', [{ type: 'title', title: { title: 'zsh', source: 'osc2', updatedAt: Date.now() } }]));
        await act(async () => window.dispatchEvent(new Event('pagehide')));
        await flush();
        expect((fake.getState() as PersistedSession).panes.find(pane => pane.id === 'surface:a')).toMatchObject({ surfaceType: 'tool' });
        act(() => {
          reportRunning('surface:a', command);
          // The second run keeps going, so its Tool persists below.
          if (index === 0) terminalRegistry.applyTerminalSemanticEvents('surface:a', [{ type: 'commandFinish', exitCode: 0 }, { type: 'promptStart' }]);
        });
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
      }
      expect(leafCount()).toBe(1);
      await act(async () => window.dispatchEvent(new Event('pagehide')));
      await flush();
      expect((fake.getState() as PersistedSession).panes.find(pane => pane.id === 'surface:a')).toMatchObject({
        command, tool: { argv: run },
      });
    } finally {
      await act(async () => { controller.abort(); await new Promise(resolve => setTimeout(resolve, 125)); });
      fake.clearInputHandler('surface:a');
      act(() => terminalRegistry.removeTerminalPaneState('surface:a'));
      _resetRunHoldsForTesting();
    }
  });

  it.each(['cmd', 'powershell'] as const)('splits rather than typing argv a %s caller\'s prompt might not read literally', async (kind) => {
    const controller = new AbortController();
    const typed: string[] = [];
    vi.spyOn(terminalRegistry, 'getTerminalShellKind').mockImplementation(id => id === 'surface:a' ? kind : null);
    vi.spyOn(terminalRegistry, 'getDefaultShellOpts').mockReturnValue({ shell: 'pwsh.exe' });
    Object.assign(fake, { toolControl: vi.fn(async () => ({ ...okToolLookup(['/repo']), run: ['program', 'C:\\dl\\$(whoami).txt'] })) });
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
      await flush();
      act(() => fake.spawnPty('surface:a'));
      fake.setInputHandler('surface:a', data => typed.push(data));
      terminalRegistry.seedTerminalManualCwd('surface:a', '/repo');
      act(() => reportRunning('surface:a', 'dor tool storybook'));
      const respond = vi.fn();
      await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
        method: SURFACE_CONTROL_METHODS.tool, surfaceId: 'surface:a',
        params: { name: 'storybook', cwd: '/repo' }, signal: controller.signal, respond,
      } })));
      await waitUntil(() => leafCount() === 2);
      // `dor` finishes and the caller's prompt returns: nothing is typed there.
      act(() => terminalRegistry.applyTerminalSemanticEvents('surface:a', [{ type: 'commandFinish', exitCode: 0 }, { type: 'promptStart' }]));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
      expect(typed).toEqual([]);
      expect(respond).not.toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ status: 'takeover' }) }));
    } finally {
      await act(async () => { controller.abort(); await new Promise(resolve => setTimeout(resolve, 125)); });
      fake.clearInputHandler('surface:a');
      act(() => terminalRegistry.removeTerminalPaneState('surface:a'));
      _resetRunHoldsForTesting();
    }
  });

  it('holds the takeover queue through unrelated completions until the typed Tool completes', async () => {
    const id = 'surface:a';
    const command = 'pnpm storybook';
    const controller = new AbortController();
    const typed: string[] = [];
    const toolControl = vi.fn(async (request: { name?: string }) => request.name === 'probe'
      ? { status: 'error', message: 'probe reached lookup' }
      : okToolLookup(['/repo']));
    Object.assign(fake, { toolControl });
    const finish = (line: string, cwd = '/repo') => {
      terminalRegistry.applyTerminalSemanticEvents(id, [{ type: 'cwd', cwd: terminalRegistry.cwdFromOsc633(cwd)! }]);
      reportRunning(id, line);
      terminalRegistry.applyTerminalSemanticEvents(id, [{ type: 'commandFinish', exitCode: 0 }, { type: 'promptStart' }]);
    };
    try {
      await act(async () => root.render(<Wall initialPaneIds={[id]} />));
      await flush();
      act(() => {
        fake.spawnPty(id);
        terminalRegistry.seedTerminalManualCwd(id, '/repo');
        reportRunning(id, 'dor tool storybook');
      });
      fake.setInputHandler(id, data => typed.push(data));
      const first = vi.fn();
      await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
        method: SURFACE_CONTROL_METHODS.tool, surfaceId: id, params: { name: 'storybook', cwd: '/repo' }, signal: controller.signal, respond: first,
      } })));
      await waitUntil(() => first.mock.calls.length > 0);
      expect(first).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ status: 'takeover', commandState: 'queued' }) }));
      act(() => terminalRegistry.applyTerminalSemanticEvents(id, [{ type: 'commandFinish', exitCode: 0 }, { type: 'promptStart' }]));
      await waitUntil(() => typed.length > 0);
      const previousRun = terminalRegistry.getTerminalPaneState(id).lastCommand!.id;
      const probe = vi.fn();
      await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
        method: SURFACE_CONTROL_METHODS.tool, surfaceId: id, params: { name: 'probe', cwd: '/repo' }, signal: controller.signal, respond: probe,
      } })));
      // Neither another command nor this command in another directory is the
      // Tool launch. Each completion remains observable for a full poll tick.
      for (const [line, cwd] of [['echo unrelated', '/repo'], [command, '/elsewhere']] as const) {
        act(() => finish(line, cwd));
        expect(terminalRegistry.getTerminalPaneState(id).lastCommand!.id).not.toBe(previousRun);
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
        expect(toolControl).toHaveBeenCalledTimes(1);
        expect(probe).not.toHaveBeenCalled();
      }
      act(() => finish(command));
      expect(terminalRegistry.getTerminalPaneState(id).currentCommand).toBeNull();
      await waitUntil(() => probe.mock.calls.length > 0);
      expect(probe).toHaveBeenCalledWith({ ok: false, error: 'probe reached lookup' });
      expect(toolControl).toHaveBeenCalledTimes(2);
      expect(typed).toEqual([`${command}\r`]);
      expect(leafCount()).toBe(1);
    } finally {
      await act(async () => { controller.abort(); await new Promise(resolve => setTimeout(resolve, 125)); });
      fake.clearInputHandler(id);
      act(() => terminalRegistry.removeTerminalPaneState(id));
    }
  });

  it.each(['agent', 'aux'] as const)('splits instead of taking over a caller with an existing %s', async (reason) => {
    if (reason === 'aux') vi.spyOn(auxTerminals, 'getAux').mockImplementation(id => id === 'surface:a' ? { id: 'surface:aux-a', parentId: 'surface:a' } : undefined);
    const typed: string[] = [];
    const controller = new AbortController();
    (fake as FakePtyAdapter & Pick<PlatformAdapter, 'toolControl'>).toolControl = vi.fn(async () => okToolLookup(null));
    let splitId: string | undefined;

    try {
      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
      });
      await flush();
      act(() => fake.spawnPty('surface:a'));
      fake.setInputHandler('surface:a', (data) => typed.push(data));
      terminalRegistry.seedTerminalManualCwd('surface:a', '/repo');
      // An agent's `dor tool` runs under the agent, so the pane reports that line.
      reportRunning('surface:a', reason === 'agent' ? 'claude' : 'dor tool storybook');

      let response: { ok: boolean; result?: { status: string; surfaceId: string } } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.tool,
            surfaceId: 'surface:a',
            params: { name: 'storybook', cwd: '/repo', minimized: false, fresh: false },
            signal: controller.signal,
            respond: (result: typeof response) => { response = result; },
          },
        }));
      });
      await flush();
      // The split exists before its handle is reported: a created tool answers
      // only once the new shell reports OSC 633.
      expect(leafCount()).toBe(2);
      splitId = Array.from(container.querySelectorAll('[data-lath-leaf]'))
        .map((leaf) => leaf.getAttribute('data-lath-leaf')!)
        .find((id) => id !== 'surface:a');
      act(() => promptBack(splitId!));
      await waitUntil(() => response !== undefined);

      expect(response?.result).toMatchObject({ status: 'created', surfaceId: splitId });
      expect(typed).toEqual([]);
      // The launch queue outlives the created response until the staged command
      // actually starts. This stubbed TerminalPane must report that startup.
      act(() => {
        terminalRegistry.seedTerminalManualCwd(splitId!, '/repo');
        reportRunning(splitId!, 'pnpm storybook');
      });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
    } finally {
      await act(async () => controller.abort());
      if (splitId) {
        pendingShellOpts.delete(splitId);
        act(() => terminalRegistry.removeTerminalPaneState(splitId!));
      }
      fake.clearInputHandler('surface:a');
      act(() => terminalRegistry.removeTerminalPaneState('surface:a'));
    }
  });

  it('offers Tool approval in cmd, which runs Tools at its learned prompt', async () => {
    terminalRegistry.setDefaultShellOpts({ shell: 'C:\\Windows\\System32\\cmd.exe' });
    const toolControl = vi.fn(async () => ({
      status: 'untrusted' as const,
      projectRoot: 'C:\\repo',
      path: 'C:\\repo\\dormouse.yml',
      name: 'storybook',
      run: 'pnpm storybook',
      upstreamUrl: null,
      warnings: [],
    }));
    (fake as FakePtyAdapter & Pick<PlatformAdapter, 'toolControl'>).toolControl = toolControl;

    try {
      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
      });
      await flush();

      let response: { ok: boolean; error?: string } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.tool,
            params: { name: 'storybook', cwd: 'C:\\repo', minimized: false, fresh: false },
            respond: (result: typeof response) => { response = result; },
          },
        }));
      });
      await flush();

      expect(response).toMatchObject({ ok: true, result: { status: 'pending' } });
      expect(container.textContent).toContain('Always allow for folder');
      expect(leafCount()).toBe(2);
    } finally {
      terminalRegistry.setDefaultShellOpts(null);
    }
  });

  // A Door created by `dor split` against another Door is the one Surface that never
  // was a pane, so it exercises the store's `addDoor` registration rather than the
  // meta a minimize retains. Every Door reader goes through `lath.getMeta`, so a
  // missing entry shows up as a Door with no metadata.
  it('a Door born from `dor split` against another Door still has store metadata', async () => {
    const getTerminalSpy = vi
      .spyOn(terminalRegistry, 'getOrCreateTerminal')
      .mockImplementation(() => ({}) as ReturnType<typeof terminalRegistry.getOrCreateTerminal>);
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />);
    });
    await flush();

    try {
      // Minimize pane-a, then split against that Door — the new Surface goes straight
      // into the baseboard without ever being laid out.
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
      });
      await flush();
      const bornId = await dispatchSplit({ surface: 'surface:a' });
      expect(leafCount()).toBe(1);

      // The persisted Door row is materialized from the store's meta, so a Door with
      // no store entry writes `component: undefined` — which `reconnect.ts` keys off
      // to decide what survives a restart.
      await act(async () => { window.dispatchEvent(new Event('pagehide')); });
      await flush();
      await flush();
      const saved = fake.getState() as {
        doors?: Array<{ id: string; title?: string; component?: string; tabComponent?: string }>;
      } | null;
      const bornDoor = saved?.doors?.find((door) => door.id === bornId);
      expect(bornDoor).toBeDefined();
      expect(bornDoor?.component).toBe('terminal');
      expect(bornDoor?.tabComponent).toBe('terminal');
      expect(bornDoor?.title).toBe(UNNAMED_PANEL_TITLE);
    } finally {
      getTerminalSpy.mockRestore();
    }
  });

  it('dor action targets refuse bare numbers and pane:N, naming the surface:N form', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:1']} initialMode="command" />);
    });
    await flush();

    for (const target of ['1', 'pane:1']) {
      let response: { ok: boolean; error?: string } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.kill,
            params: { surface: target, confirmation: { mode: 'dangerously' } },
            respond: (r: typeof response) => { response = r; },
          },
        }));
      });
      await flush();
      expect(response).toEqual({ ok: false, error: `'${target}' is not a Surface handle; use surface:1` });
    }
    expect(container.querySelector('[data-lath-leaf="surface:1"]')).not.toBeNull();
  });

  it('dor action targets can resolve surface:self from the caller id', async () => {
    let response: { ok: boolean; error?: string } | undefined;
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
    });
    await flush();

    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: {
          method: SURFACE_CONTROL_METHODS.kill,
          surfaceId: 'surface:a',
          params: { surface: 'surface:self', confirmation: { mode: 'dangerously' } },
          respond: (r: typeof response) => { response = r; },
        },
      }));
    });
    await flush();

    expect(response?.ok).toBe(true);
    expect(response?.error).toBeUndefined();
    expect(container.querySelector('[data-lath-leaf="surface:a"]')).toBeNull();
  });

  it('keeps visible terminal sessions mounted until the kill fade completes', async () => {
    globalThis.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent() { return false; },
    })) as unknown as typeof matchMedia;
    const disposeSpy = vi.spyOn(terminalRegistry, 'disposeSession');

    try {
      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />);
      });
      await flush();

      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.kill,
            params: { surface: 'surface:a', confirmation: { mode: 'dangerously' } },
            respond: () => {},
          },
        }));
      });

      expect(disposeSpy).not.toHaveBeenCalledWith('surface:a');

      await act(async () => {
        await new Promise((r) => setTimeout(r, 500));
      });

      expect(disposeSpy).toHaveBeenCalledWith('surface:a');
    } finally {
      disposeSpy.mockRestore();
    }
  });

  it('finishes a kill when the dying pane is minimized during its fade', async () => {
    const originalMatchMedia = globalThis.matchMedia;
    globalThis.matchMedia = ((query: string) => ({ ...originalMatchMedia(query), matches: false })) as typeof matchMedia;
    const disposeSpy = vi.spyOn(terminalRegistry, 'disposeSession');
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />));
      await flush();
      await act(async () => { container.querySelector<HTMLElement>('[data-lath-leaf="surface:a"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
      await dispatchKill('surface:a');
      expect(disposeSpy).not.toHaveBeenCalledWith('surface:a');
      await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true, cancelable: true })); });
      await act(async () => { await new Promise((r) => setTimeout(r, 500)); });
      expect(container.querySelector('[data-door-id="surface:a"]')).toBeNull();
      expect(disposeSpy).toHaveBeenCalledWith('surface:a');
    } finally {
      disposeSpy.mockRestore();
      globalThis.matchMedia = originalMatchMedia;
    }
  });

  // The focus decision the Wall makes for a pane: `data-focused` on the mocked
  // TerminalPane mirrors `mode === 'passthrough' && selected`.
  const focusOf = (id: string): string | null =>
    container.querySelector(`[data-session-id="${id}"]`)?.getAttribute('data-focused') ?? null;

  async function dispatchSplit(params: Record<string, unknown>, surfaceId?: string): Promise<string> {
    let response: { ok: boolean; result?: { surfaceId?: string } } | undefined;
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: {
          method: SURFACE_CONTROL_METHODS.split,
          ...(surfaceId === undefined ? {} : { surfaceId }),
          params,
          respond: (r: typeof response) => { response = r; },
        },
      }));
    });
    await flush();
    expect(response?.ok, JSON.stringify(response)).toBe(true);
    return response!.result!.surfaceId!;
  }

  /** `dor kill --dangerously` on one surface; returns the control response. */
  async function dispatchKill(surface: string): Promise<{ ok: boolean } | undefined> {
    let response: { ok: boolean } | undefined;
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: {
          method: SURFACE_CONTROL_METHODS.kill,
          params: { surface, confirmation: { mode: 'dangerously' } },
          respond: (r: typeof response) => { response = r; },
        },
      }));
    });
    await flush();
    return response;
  }

  it('reopens command mode when the pane under rename is killed without a blur', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />));
    await flush();
    const key = (name: string) => act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })); });
    await act(async () => { container.querySelector<HTMLElement>('[data-lath-leaf="surface:a"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    await key(',');
    const input = container.querySelector<HTMLInputElement>('[data-pane-header-for="surface:a"] input');
    expect(input).not.toBeNull();
    // WebKit removes a focused node without dispatching a blur.
    const swallow = (e: FocusEvent) => e.stopPropagation();
    window.addEventListener('focusout', swallow, true);
    try {
      expect((await dispatchKill('surface:a'))?.ok).toBe(true);
      await waitUntil(() => container.querySelector('[data-lath-leaf="surface:a"]') === null);
      await key('m');
      expect(container.querySelector('[data-door-id="surface:b"]')).not.toBeNull();
    } finally {
      window.removeEventListener('focusout', swallow, true);
    }
  });

  async function dispatchAgentBrowser(params: Record<string, unknown>): Promise<string> {
    const response = await dispatchAgentBrowserResponse(params);
    expect(response?.ok).toBe(true);
    return response!.result!.surfaceId!;
  }

  async function dispatchAgentBrowserResponse(params: Record<string, unknown>): Promise<{ ok: boolean; result?: { surfaceId?: string } } | undefined> {
    let response: { ok: boolean; result?: { surfaceId?: string } } | undefined;
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: {
          method: SURFACE_CONTROL_METHODS.browser,
          params: { provider: 'agent-browser', ...params },
          respond: (r: typeof response) => { response = r; },
        },
      }));
    });
    await flush();
    return response;
  }

  /** `dor iframe <url>`; returns the new surface's `{ id }`. */
  async function dispatchIframe(url: string): Promise<{ id: string }> {
    let response: { ok: boolean; result?: { surfaceId: string } } | undefined;
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: {
          method: SURFACE_CONTROL_METHODS.iframe,
          params: { url },
          respond: (r: typeof response) => { response = r; },
        },
      }));
    });
    await flush();
    expect(response?.ok).toBe(true);
    return { id: response!.result!.surfaceId };
  }

  /** `dor agent-browser --key <name>` asking this Wall what that key's session is called. */
  async function dispatchResolveAgentBrowserKey(key: string): Promise<unknown> {
    let response: unknown;
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: {
          method: SURFACE_CONTROL_METHODS.resolveBrowser,
          params: { provider: 'agent-browser', key },
          respond: (r: unknown) => { response = r; },
        },
      }));
    });
    await flush();
    return response;
  }

  /** `dor agent-browser --surface <handle>`'s host half; returns the raw control response. */
  async function dispatchResolveBrowser(surface: string, provider = 'agent-browser'): Promise<unknown> {
    let response: unknown;
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: {
          method: SURFACE_CONTROL_METHODS.resolveBrowser,
          params: { provider, surface },
          respond: (r: unknown) => { response = r; },
        },
      }));
    });
    await flush();
    return response;
  }

  describe('a press reported from inside a proxied frame', () => {
    const PROXY = 'http://127.0.0.1:61234';
    const press = (source: Window | null) => act(async () => {
      window.dispatchEvent(new MessageEvent('message', { origin: PROXY, source, data: { __dormouse: 'pointerdown' } }));
    });

    async function frameBeside(wall: ReactElement) {
      fake.createIframeProxyUrl = vi.fn(async () => ({ ok: true as const, url: `${PROXY}/app` }));
      await act(async () => root.render(wall));
      await flush();
      const { id } = await dispatchIframe('http://localhost:5173/');
      await flushFrame();
      return container.querySelector<HTMLIFrameElement>(`[data-lath-leaf="${id}"] iframe`)!;
    }

    it('changes nothing from a frame without focus', async () => {
      const frame = await frameBeside(<Wall initialPaneIds={['surface:a']} initialMode="passthrough" />);
      const focus = vi.spyOn(frame, 'focus');
      await press(frame.contentWindow);
      await flushFrame();
      expect(focus).not.toHaveBeenCalled();
      expect(document.activeElement).not.toBe(frame);
      expect(focusOf('surface:a')).toBe('true');
    });

    const leader = (source: Window | null) => act(async () => {
      window.dispatchEvent(new MessageEvent('message', { origin: PROXY, source, data: { __dormouse: 'leader' } }));
    });

    it('keeps the terminal in passthrough for a leader chord from a frame without focus', async () => {
      const onEvent = vi.fn();
      const frame = await frameBeside(<Wall initialPaneIds={['surface:a']} initialMode="passthrough" onEvent={onEvent} />);
      onEvent.mockClear();
      await leader(frame.contentWindow);
      await flushFrame();
      expect(focusOf('surface:a')).toBe('true');
      expect(onEvent).not.toHaveBeenCalledWith({ type: 'modeChange', mode: 'command' });
    });

    it('leaves passthrough for a leader chord from the frame holding focus', async () => {
      const onEvent = vi.fn();
      const frame = await frameBeside(<Wall initialPaneIds={['surface:a']} initialMode="passthrough" onEvent={onEvent} />);
      frame.focus();
      await press(frame.contentWindow);
      await flushFrame();
      await leader(frame.contentWindow);
      await flushFrame();
      expect(onEvent).toHaveBeenCalledWith({ type: 'modeChange', mode: 'command' });
      expect(document.activeElement).not.toBe(frame);
    });

    it('enters the pane for a press from the frame holding focus, without focusing it again', async () => {
      const frame = await frameBeside(<Wall initialPaneIds={['surface:a']} initialMode="passthrough" />);
      frame.focus();
      const focus = vi.spyOn(frame, 'focus');
      await press(frame.contentWindow);
      await flushFrame();
      expect(focus).not.toHaveBeenCalled();
      expect(focusOf('surface:a')).toBe('false');
    });
  });

  it('dor split --focus transfers focus to the new surface (passthrough)', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="passthrough" />);
    });
    await flush();
    // The seeded pane starts focused (passthrough + selected).
    expect(focusOf('surface:a')).toBe('true');

    const newId = await dispatchSplit({ direction: 'right', focus: true });

    // Focus moves to the freshly split surface; the caller is no longer focused.
    expect(focusOf(newId)).toBe('true');
    expect(focusOf('surface:a')).toBe('false');
  });

  // docs/specs/dor-cli.md -> "Focus intent": only --focus, never the caller's line.
  it.each([
    { line: 'dor split', params: { focus: false }, focused: false },
    { line: 'dor split -- pnpm dev', params: { command: ['pnpm', 'dev'], focus: false }, focused: false },
    { line: 'claude', params: { focus: true }, focused: true },
  ])('dor split from $line with $params focuses the new surface: $focused', async ({ line, params, focused }) => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="passthrough" />);
    });
    await flush();
    reportRunning('surface:a', line);
    try {
      const newId = await dispatchSplit({ direction: 'right', ...params }, 'surface:a');
      expect(focusOf('surface:a')).toBe(focused ? 'false' : 'true');
      expect(focusOf(newId)).toBe(focused ? 'true' : 'false');
    } finally {
      act(() => terminalRegistry.removeTerminalPaneState('surface:a'));
    }
  });

  it('a split mints its id from the host pool', async () => {
    await installSurfaceIdPool(async (count) => Array.from({ length: count }, (_, i) => `surface:${7 + i}`), 0);
    try {
      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:6']} initialMode="passthrough" />);
      });
      await flush();
      expect(await dispatchSplit({ direction: 'right' })).toBe('surface:7');
    } finally {
      resetSurfaceIdPool();
    }
  });

  it('dor split -- <command> keeps focus on the calling surface (passthrough)', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="passthrough" />);
    });
    await flush();
    expect(focusOf('surface:a')).toBe('true');

    // Explicit false preserves focus regardless of the initial command.
    const newId = await dispatchSplit({ direction: 'right', command: ['echo', 'hi'], focus: false });

    // The initial command runs in the background: the caller keeps focus and the
    // new surface is not focused.
    expect(focusOf('surface:a')).toBe('true');
    expect(focusOf(newId)).toBe('false');
  });

  it.each(['agent-browser', 'playwright'] as const)('focuses the %s Surface, created or reused, only with --focus', async provider => {
    hostBrowsers();
    const onEvent = vi.fn();
    const selected = () => onEvent.mock.calls.filter(([event]) => event.type === 'selectionChange').at(-1)?.[0]?.id;
    vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    await act(async () => { root.render(<Wall initialPaneIds={['surface:a']} initialMode="passthrough" onEvent={onEvent} />); });
    await flush();
    const invoke = async (focus: boolean) => {
      let response: { ok: boolean; result?: { surfaceId: string; minimized: boolean } } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
          method: SURFACE_CONTROL_METHODS.browser, surfaceId: 'surface:a',
          params: { provider, session: 'focus-review', focus },
          respond: (result: typeof response) => { response = result; },
        } }));
      });
      await flush();
      expect(response?.ok).toBe(true);
      return response!.result!;
    };
    try {
      // Typed alone at the caller's prompt, neither creation nor reuse focuses.
      reportRunning('surface:a', `dor ${provider} open :5173`);
      const { surfaceId: browserId } = await invoke(false);
      expect(focusOf('surface:a')).toBe('true');
      await invoke(false);
      expect(focusOf('surface:a')).toBe('true');
      await invoke(true);
      expect(selected()).toBe(browserId);
      await act(async () => { container.querySelector<HTMLElement>(`[data-lath-leaf="${browserId}"] [aria-label="Minimize"]`)!.click(); });
      await flush();
      await act(async () => { getWallHandle(DEFAULT_WORKSPACE_ID)!.focusSurface('surface:a', false); });
      await flush();
      expect((await invoke(false)).minimized).toBe(true);
      expect(focusOf('surface:a')).toBe('true');
      expect((await invoke(true)).minimized).toBe(false);
      expect(selected()).toBe(browserId);
    } finally { act(() => terminalRegistry.removeTerminalPaneState('surface:a')); }
  });

  it('uses browser --from as placement and refuses an unavailable reference before attaching', async () => {
    const { requests } = hostBrowsers();
    await act(async () => { root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />); });
    await flush();
    const untouched = vi.spyOn(terminalRegistry, 'isUntouched').mockImplementation(id => id === 'surface:b');
    try {
      const failed = await dispatchAgentBrowserResponse({ session: 'placement', from: 'surface:missing' });
      expect(failed?.ok).toBe(false);
      expect(requests('attach')).toEqual([]);
      const id = await dispatchAgentBrowser({ session: 'placement', from: 'surface:b' });
      expect(container.querySelector('[data-lath-leaf="surface:a"]')).not.toBeNull();
      expect(container.querySelector('[data-lath-leaf="surface:b"]')).toBeNull();
      expect(container.querySelector(`[data-lath-leaf="${id}"]`)).not.toBeNull();
    } finally { untouched.mockRestore(); }
  });

  it('ignores a minimized or stale browser --from when the browser already has a Surface', async () => {
    const { requests } = hostBrowsers();
    vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    await act(async () => { root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />); });
    await flush();
    const bySession = await dispatchAgentBrowser({ session: 'placed', from: 'surface:b' });
    const byKey = await dispatchAgentBrowser({ key: 'docs', session: 'dormouse.test.docs', from: 'surface:b' });
    // The agent's own terminal goes to the Door row, so its `--from surface:self` names no visible Surface.
    await act(async () => { container.querySelector<HTMLElement>('[data-lath-leaf="surface:b"] [aria-label="Minimize"]')!.click(); });
    await flush();
    expect(container.querySelector('[data-door-id="surface:b"]')).not.toBeNull();
    const attaches = requests('attach').length;
    for (const from of ['surface:b', 'surface:missing']) {
      expect(await dispatchAgentBrowserResponse({ session: 'placed', from })).toMatchObject({ ok: true, result: { status: 'existing', surfaceId: bySession } });
      expect(await dispatchAgentBrowserResponse({ key: 'docs', session: 'dormouse.test.docs', from })).toMatchObject({ ok: true, result: { status: 'existing', surfaceId: byKey } });
    }
    expect(requests('attach').length).toBeGreaterThan(attaches);
    // A browser it would create still refuses the reference before attaching.
    const before = requests('attach').length;
    expect(await dispatchAgentBrowserResponse({ session: 'unplaced', from: 'surface:b' })).toMatchObject({ ok: false });
    expect(requests('attach')).toHaveLength(before);
  });

  it('refuses browser --from on resolution only for a binding command that finds no Surface, and never on diagnostics or viewport', async () => {
    hostBrowsers();
    vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    await act(async () => { root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />); });
    await flush();
    const control = async (method: string, params: Record<string, unknown>) => {
      let response: { ok: boolean; result?: { binding?: { session: string }; surfaceId?: string }; error?: string } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
          method, params: { provider: 'agent-browser', key: 'docs', ...params }, respond: (r: typeof response) => { response = r; },
        } }));
      });
      await flush();
      return response;
    };
    const resolve = (params: Record<string, unknown>) => control(SURFACE_CONTROL_METHODS.resolveBrowser, params);
    // No Surface holds the key: a command that may bind would place one, so it is refused before the provider runs.
    expect(await resolve({ from: 'surface:missing', proposed: { cwd: '/repo' } })).toMatchObject({ ok: false });
    // An informational command places nothing.
    expect(await resolve({ from: 'surface:missing' })).toMatchObject({ ok: true });
    const session = (await resolve({ from: 'surface:b', proposed: { cwd: '/repo' } }))?.result?.binding?.session;
    expect(session).toEqual(expect.any(String));
    const id = await dispatchAgentBrowser({ key: 'docs', session, cwd: '/repo', from: 'surface:b' });
    await act(async () => { container.querySelector<HTMLElement>('[data-lath-leaf="surface:b"] [aria-label="Minimize"]')!.click(); });
    await flush();
    for (const from of ['surface:b', 'surface:missing']) {
      expect(await resolve({ from, proposed: { cwd: '/repo' } })).toMatchObject({ ok: true, result: { binding: { session } } });
      expect(await control(SURFACE_CONTROL_METHODS.browserDiagnostics, { from })).toMatchObject({ ok: true, result: { surfaceId: id } });
      expect(await control(SURFACE_CONTROL_METHODS.browserViewport, { from })).toMatchObject({ ok: true });
    }
  });

  it('keeps dor agent-browser focus-neutral but enters passthrough for a user port activation', async () => {
    const defaultSession = sessionForKey('default');
    hostBrowsers();
    const onEvent = vi.fn();
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);

    try {
      // The CLI arm creates Browser B without moving selection or keyboard input
      // away from the passthrough terminal.
      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:a']} initialMode="passthrough" onEvent={onEvent} />);
      });
      await flush();
      expect(focusOf('surface:a')).toBe('true');

      await dispatchAgentBrowser({
        session: defaultSession,
        surface: 'surface:a',
      });
      expect(focusOf('surface:a')).toBe('true');

      // Return to command mode, then invoke the human right-click path. Even
      // from command mode, activating a port is an explicit focus request:
      // Browser B becomes selected in passthrough.
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', code: 'AltLeft', location: 1, bubbles: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', code: 'AltRight', location: 2, bubbles: true }));
      });
      await flush();

      let launch = Promise.withResolvers<{ ok: true; session: string; stream: number }>();
      const { requests } = hostBrowsers({ launch: () => launch.promise });
      if (!fake.hasPty('surface:a')) fake.spawnPty('surface:a');
      fake.setOpenPorts('surface:a', [{
        protocol: 'tcp',
        family: 'IPv4',
        address: '127.0.0.1',
        port: 5173,
        pid: 100,
        processName: 'vite',
      }]);
      onEvent.mockClear();

      const header = container.querySelector<HTMLElement>('[data-pane-header-for="surface:a"]')!;
      await act(async () => {
        header.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 10,
          clientY: 10,
        }));
      });
      await flush();

      const openIn = document.querySelector<HTMLButtonElement>('[data-terminal-context] button[aria-label="Open in…"]');
      expect(openIn).not.toBeNull();
      const contextMenu = openIn!.closest('[data-terminal-context]')!;
      expect(contextMenu.closest('[data-lath-leaf]')).toBeNull();
      expect(contextMenu.closest('.lath-host')).toBe(header.closest('.lath-host'));
      expect(contextMenu.closest('.lath-leaf-body')).toBeNull();
      const choose = async () => {
        await act(async () => openIn!.click());
        await act(async () => {
          contextMenu.querySelector('button[aria-label="Open in agent-browser screencast"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
      };
      await choose();
      await flush();

      expect(document.querySelector('[data-terminal-context]:not([aria-hidden="true"])')).not.toBeNull();
      await act(async () => launch.reject(new Error('Browser unavailable')));
      await flush();
      expect(document.querySelector('[data-terminal-context]:not([aria-hidden="true"])')).not.toBeNull();
      launch = Promise.withResolvers<{ ok: true; session: string; stream: number }>();
      await choose();
      await act(async () => launch.resolve({ ok: true, session: 'context-browser', stream: 4321 }));
      await flush();

      expect(onEvent).toHaveBeenCalledWith({ type: 'selectionChange', id: expect.any(String), kind: 'pane' });
      expect(container.querySelector('[data-lath-leaf="surface:a"]')).not.toBeNull();
      expect(onEvent).toHaveBeenCalledWith({ type: 'modeChange', mode: 'passthrough' });
      expect(requests('launch')).toContainEqual(expect.objectContaining({
        provider: 'agent-browser', binding: {}, op: 'launch', url: 'http://127.0.0.1:5173/', headed: false,
      }));
      expect(document.querySelector('[data-terminal-context]:not([aria-hidden="true"])')).toBeNull();
      expect(focusOf('surface:a')).toBe('false');
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('dor split -- (empty tail) opens a blank surface without stealing focus', async () => {
    await act(async () => {
      root.render(<Wall initialPaneIds={['surface:a']} initialMode="passthrough" />);
    });
    await flush();
    expect(focusOf('surface:a')).toBe('true');

    // A blank split also preserves focus.
    const newId = await dispatchSplit({ direction: 'right', focus: false });

    expect(focusOf('surface:a')).toBe('true');
    expect(focusOf(newId)).toBe('false');
  });

  /** A pane header control; Kill is a user-visible closure, which does prompt.
   *  `isUntouched` short-circuits the kill confirmation so a kill is one click. */
  async function clickHeaderControl(paneId: string, label: 'Kill' | 'Minimize'): Promise<void> {
    const untouched = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(true);
    try {
      const button = container.querySelector<HTMLButtonElement>(
        `[data-lath-leaf="${paneId}"] button[aria-label="${label}"]`,
      );
      expect(button, `no ${label} button on ${paneId}`).not.toBeNull();
      await act(async () => {
        button!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      await flush();
    } finally {
      untouched.mockRestore();
    }
  }

  // The kill gesture (`requestKill`): docs/specs/layout.md → "Kill confirmation".
  const confirmKillOverlay = () => Array.from(document.body.querySelectorAll('h2')).find(h => h.textContent === 'Confirm kill') ?? null;

  it('closes an untouched pane at once and stages the confirm overlay for a touched one', async () => {
    const untouched = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(true);
    await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />));
    await flush();
    const kill = (id: string) => act(async () => {
      container.querySelector<HTMLButtonElement>(`[data-lath-leaf="${id}"] button[aria-label="Kill"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await kill('surface:b');
    await flush();
    expect(confirmKillOverlay()).toBeNull();
    expect(container.querySelector('[data-lath-leaf="surface:b"]')).toBeNull();
    untouched.mockReturnValue(false);
    await kill('surface:a');
    expect(confirmKillOverlay()).not.toBeNull();
    expect(container.querySelector('[data-lath-leaf="surface:a"]')).not.toBeNull();
  });

  it.each(['reject', 'accept'] as const)('keeps a Kill prompt raised while the previous one exits (%s)', async (answer) => {
    const untouched = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    const pinned = cfg.killConfirm.char;
    cfg.killConfirm.char = 'q';
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b', 'surface:c']} initialMode="command" />));
      await flush();
      const kill = (id: string) => act(async () => {
        container.querySelector<HTMLButtonElement>(`[data-lath-leaf="${id}"] button[aria-label="Kill"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      await kill('surface:a');
      expect(confirmKillOverlay()).not.toBeNull();
      await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: answer === 'accept' ? 'q' : '1', bubbles: true, cancelable: true })); });
      await kill('surface:b');
      await act(async () => { await new Promise((r) => setTimeout(r, 500)); });
      expect(confirmKillOverlay()).not.toBeNull();
      expect(container.querySelector('[data-lath-leaf="surface:b"]')).not.toBeNull();
    } finally {
      cfg.killConfirm.char = pinned;
      untouched.mockRestore();
    }
  });

  it('kills from a click on the Kill prompt\'s letter', async () => {
    const untouched = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    const pinned = cfg.killConfirm.char;
    cfg.killConfirm.char = 'q';
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />));
      await flush();
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-lath-leaf="surface:a"] button[aria-label="Kill"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      expect(confirmKillOverlay()).not.toBeNull();
      await act(async () => { document.body.querySelector<HTMLButtonElement>('button[aria-label="Confirm with q"]')!.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 500)); });
      expect(confirmKillOverlay()).toBeNull();
      expect(container.querySelector('[data-lath-leaf="surface:a"]')).toBeNull();
      expect(container.querySelector('[data-lath-leaf="surface:b"]')).not.toBeNull();
    } finally {
      cfg.killConfirm.char = pinned;
      untouched.mockRestore();
    }
  });

  it('cancels a Kill prompt when a Door click enters another Surface', async () => {
    const untouched = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />));
      await flush();
      await act(async () => { container.querySelector<HTMLButtonElement>('[data-lath-leaf="surface:b"] button[aria-label="Minimize"]')!.click(); });
      await flush();
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-lath-leaf="surface:a"] button[aria-label="Kill"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      expect(confirmKillOverlay()).not.toBeNull();
      await act(async () => { container.querySelector<HTMLElement>('[data-door-id="surface:b"] button')!.click(); });
      await flush();
      expect(container.querySelector('[data-lath-leaf="surface:b"]')).not.toBeNull();
      expect(confirmKillOverlay()).toBeNull();
    } finally {
      untouched.mockRestore();
    }
  });

  it('takes a Kill prompt down when its Surface closes by another route', async () => {
    const untouched = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />));
      await flush();
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-lath-leaf="surface:a"] button[aria-label="Kill"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      expect(confirmKillOverlay()).not.toBeNull();
      // An agent's `dor kill` closes the same Surface while the prompt waits.
      expect((await dispatchKill('surface:a'))?.ok).toBe(true);
      await waitUntil(() => container.querySelector('[data-lath-leaf="surface:a"]') === null);
      expect(confirmKillOverlay()).toBeNull();
      await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true, cancelable: true })); });
      expect(container.querySelector('[data-door-id="surface:b"]')).not.toBeNull();
    } finally {
      untouched.mockRestore();
    }
  });

  /** pane-a is an untouched shell owning an aux terminal whose own entry is `auxEntry`. */
  function untouchedShellWithAux(auxEntry: Partial<TerminalEntry>): () => void {
    registry.set('surface:a', { untouched: true, terminal: { focus() {}, blur() {} } } as unknown as TerminalEntry);
    registry.set('surface:aux-a', auxEntry as TerminalEntry);
    const aux: auxTerminals.AuxTerminal = { id: 'surface:aux-a', parentId: 'surface:a' };
    vi.spyOn(auxTerminals, 'getAux').mockImplementation(id => id === 'surface:a' ? aux : undefined);
    vi.spyOn(auxTerminals, 'auxHasWork').mockResolvedValue(false);
    vi.spyOn(auxTerminals, 'closeAuxParent').mockImplementation(() => {});
    return () => { registry.delete('surface:a'); registry.delete('surface:aux-a'); };
  }

  it('confirms killing an untouched shell whose aux terminal holds user input', async () => {
    const cleanup = untouchedShellWithAux({ untouched: false, auxBusy: false });
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />));
      await flush();
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-lath-leaf="surface:a"] button[aria-label="Kill"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      await flush();
      expect(confirmKillOverlay()).not.toBeNull();
      expect(getWallHandle(DEFAULT_WORKSPACE_ID)!.needsCloseConfirmation()).toBe(true);
    } finally {
      cleanup();
    }
  });

  it('reveals an aux terminal with running work when it blocks its source closing', async () => {
    const cleanup = untouchedShellWithAux({ untouched: false, auxBusy: true });
    // The context reads the source's cursor to choose its side.
    Object.assign(registry.get('surface:a')!.terminal, { rows: 24, buffer: { active: { baseY: 0, cursorY: 0, viewportY: 0 } } });
    vi.spyOn(auxTerminals, 'auxHasWork').mockResolvedValue(true);
    vi.spyOn(auxTerminals, 'openAux').mockResolvedValue({ id: 'surface:aux-a', parentId: 'surface:a' });
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />));
      await flush();
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-lath-leaf="surface:a"] button[aria-label="Kill"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      await flush();
      const context = container.querySelector<HTMLElement>('[data-terminal-context]')!;
      expect(context.dataset.contextMode).toBe('aux');
      expect(context.textContent).toContain('The aux terminal has running work');
    } finally {
      cleanup();
    }
  });

  it('refuses a `dor kill` blocked by aux terminal work without revealing it, and reaches the aux terminal by its id', async () => {
    const cleanup = untouchedShellWithAux({ untouched: false, auxBusy: true, aux: { parentId: 'surface:a' } });
    vi.spyOn(auxTerminals, 'auxHasWork').mockResolvedValue(true);
    vi.spyOn(auxTerminals, 'auxParentOf').mockImplementation(id => id === 'surface:aux-a' ? 'surface:a' : undefined);
    const killAux = vi.spyOn(auxTerminals, 'killAux').mockImplementation(() => {});
    const control = async (method: string, params: Record<string, unknown>) => {
      let answer: { ok: boolean; error?: string; result?: unknown } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: { method, params, respond: (r: typeof answer) => { answer = r; } } }));
      });
      await flush();
      return answer!;
    };
    const typing = document.createElement('input');
    document.body.appendChild(typing);
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />));
      await flush();
      typing.focus();
      const refused = await control(SURFACE_CONTROL_METHODS.kill, { surface: 'surface:a', confirmation: { mode: 'dangerously' } });
      expect(refused.ok).toBe(false);
      expect(refused.error).toContain('dor kill surface:aux-a');
      expect(container.querySelector('[data-terminal-context]')).toBeNull();
      expect(document.activeElement).toBe(typing);
      expect(container.querySelector('[data-lath-leaf="surface:a"]')).not.toBeNull();

      const pending = vi.spyOn(pendingKills, 'isPendingKillSession').mockImplementation(id => id === 'surface:aux-a');
      for (const method of [SURFACE_CONTROL_METHODS.read, SURFACE_CONTROL_METHODS.kill]) {
        expect(await control(method, { surface: 'surface:aux-a', confirmation: { mode: 'dangerously' } }))
          .toEqual({ ok: false, error: "surface 'surface:aux-a' is a pending kill" });
      }
      pending.mockRestore();
      expect(killAux).not.toHaveBeenCalled();

      for (const lines of [0, -1, 1.5, '2']) {
        expect(await control(SURFACE_CONTROL_METHODS.read, { surface: 'surface:aux-a', lines }))
          .toEqual({ ok: false, error: 'lines must be a positive integer' });
      }
      const read = await control(SURFACE_CONTROL_METHODS.read, { surface: 'surface:aux-a' });
      expect(read).toMatchObject({ ok: true, result: { surfaceId: 'surface:aux-a' } });
      const killed = await control(SURFACE_CONTROL_METHODS.kill, { surface: 'surface:aux-a', confirmation: { mode: 'dangerously' } });
      expect(killed).toMatchObject({ ok: true, result: { status: 'killed', surfaceId: 'surface:aux-a' } });
      expect(killAux).toHaveBeenCalledExactlyOnceWith('surface:aux-a');
      expect(container.querySelector('[data-lath-leaf="surface:a"]')).not.toBeNull();
    } finally {
      typing.remove();
      cleanup();
    }
  });

  it('closes a Workspace whose only shell is untouched, with an idle untouched aux terminal, without confirming', async () => {
    const cleanup = untouchedShellWithAux({ untouched: true, auxBusy: false });
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
      await flush();
      expect(getWallHandle(DEFAULT_WORKSPACE_ID)!.needsCloseConfirmation()).toBe(false);
    } finally {
      cleanup();
    }
  });

  /** Minimize pane-a beside pane-b (the Door stays selected) and press the kill key on it. */
  async function killSelectedDoor(): Promise<void> {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />));
    await flush();
    await act(async () => { container.querySelector<HTMLElement>('[data-lath-leaf="surface:a"] [aria-label="Minimize"]')!.click(); });
    await flush();
    expect(container.querySelector('[data-door-id="surface:a"]')).not.toBeNull();
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true })); });
    await flushFrame();
    await flush();
  }

  it('closes an untouched Door in place, with no overlay', async () => {
    vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(true);
    await killSelectedDoor();
    expect(container.querySelector('[data-door-id="surface:a"]')).toBeNull();
    expect(container.querySelector('[data-lath-leaf="surface:a"]')).toBeNull();
    expect(confirmKillOverlay()).toBeNull();
  });

  it('reattaches a touched Door into the confirm overlay', async () => {
    vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    await killSelectedDoor();
    expect(container.querySelector('[data-door-id="surface:a"]')).toBeNull();
    expect(container.querySelector('[data-lath-leaf="surface:a"]')).not.toBeNull();
    expect(confirmKillOverlay()).not.toBeNull();
  });

  it.each([
    ['surface:a', 'surface:b', true],
    ['surface:b', 'pane-c', true],
    ['pane-c', 'surface:b', true],
    ['surface:b', 'pane-c', false],
  ] as const)('returns keyboard focus from deleted Door %s to %s (confirm: %s)', async (target, next, confirm) => {
    vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(!confirm);
    const onEvent = vi.fn();
    await act(async () => root.render(<Wall initialPaneIds={['pane-live', 'surface:a', 'surface:b', 'pane-c']} initialMode="command" onEvent={onEvent} />));
    await flush();
    for (const id of ['surface:a', 'surface:b', 'pane-c']) {
      await act(async () => { container.querySelector<HTMLElement>(`[data-lath-leaf="${id}"] [aria-label="Minimize"]`)!.click(); });
      await flush();
    }
    const press = async (key: string) => {
      await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
      await flush();
    };
    for (let i = ['surface:a', 'surface:b', 'pane-c'].indexOf(target); i < 2; i++) await press('ArrowLeft');
    await press('x');
    await flushFrame();
    await flush();
    if (confirm) {
      expect(confirmKillOverlay()).not.toBeNull();
      expect(container.querySelector(`[data-lath-leaf="${target}"]`)).not.toBeNull();
      await press(document.body.querySelector('.text-xl')!.textContent!);
      await flush();
    }
    expect(container.querySelector(`[data-lath-leaf="${target}"]`)).toBeNull();
    expect(onEvent.mock.calls.filter(([event]) => event.type === 'selectionChange').at(-1)?.[0])
      .toEqual({ type: 'selectionChange', id: next, kind: 'door' });
    expect(container.querySelector('[data-focused="true"]')).toBeNull();
  });

  it('drops a kill gesture whose aux terminal inspection outlives the pane', async () => {
    vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    const aux: auxTerminals.AuxTerminal = { id: 'surface:aux-a', parentId: 'surface:a' };
    vi.spyOn(auxTerminals, 'getAux').mockImplementation(id => id === 'surface:a' ? aux : undefined);
    vi.spyOn(auxTerminals, 'closeAuxParent').mockImplementation(() => {});
    const inspections: Array<(busy: boolean) => void> = [];
    vi.spyOn(auxTerminals, 'auxHasWork').mockImplementation(() => new Promise<boolean>(resolve => { inspections.push(resolve); }));
    await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />));
    await flush();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-lath-leaf="surface:a"] button[aria-label="Kill"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(inspections).toHaveLength(1);
    // A `dor kill` lands while the gesture's inspection is still pending and
    // closes the pane first (its own inspection answered idle).
    let killed: { ok: boolean } | undefined;
    window.dispatchEvent(new CustomEvent('dormouse:control-request', {
      detail: { method: SURFACE_CONTROL_METHODS.kill, params: { surface: 'surface:a', confirmation: { mode: 'dangerously' } }, respond: (r: typeof killed) => { killed = r; } },
    }));
    for (const index of [1]) {
      await act(async () => { while (inspections.length <= index) await new Promise(r => setTimeout(r, 0)); });
      await act(async () => { inspections[index](false); });
    }
    await flush();
    expect(killed?.ok).toBe(true);
    await act(async () => { inspections[0](false); });
    await flush();
    expect(confirmKillOverlay()).toBeNull();
  });

  it('seeds multiple initial panes with the aspect-aware layout (geometry is measured before the seed)', async () => {
    // jsdom has no layout, so stub the container measurement wide. The seed reads the
    // store's geometry via `autoEdge`; if that geometry lags behind the measurement
    // (the old passive-effect report left it at the initial 0×0 on mount), the aspect
    // heuristic sees a square and stacks every pane vertically. A wide container must
    // instead produce `row[A, col[B,C]]`: A is the full-height left column.
    const origRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function () {
      return { x: 0, y: 0, top: 0, left: 0, right: 1200, bottom: 740, width: 1200, height: 740, toJSON() {} } as DOMRect;
    };
    try {
      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:a', 'surface:b', 'pane-c']} initialMode="command" />);
      });
      await flush();

      const leafOf = (id: string) => container.querySelector<HTMLElement>(`[data-lath-leaf="${id}"]`);
      const heightOf = (id: string) => parseFloat(leafOf(id)!.style.height);
      const leftOf = (id: string) => parseFloat(leafOf(id)!.style.left);

      expect(leafCount()).toBe(3);
      // A is the left column: full container height and flush to the left edge.
      expect(heightOf('surface:a')).toBeGreaterThan(700);
      expect(leftOf('surface:a')).toBe(0);
      // B and C share the right column: offset right and each roughly half-height —
      // i.e. NOT a pure vertical stack (which would leave all three at left:0).
      expect(leftOf('surface:b')).toBeGreaterThan(0);
      expect(leftOf('pane-c')).toBeGreaterThan(0);
      expect(heightOf('surface:b')).toBeLessThan(500);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = origRect;
    }
  });

  it('registers exactly one handle, under the default Workspace, for a bare Wall', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
    await flush();
    // The compatibility rule: a Wall with no `workspaceId` still registers, so
    // the `dor` router always finds one (docs/specs/layout.md → "Workspaces").
    expect(listWallHandles()).toHaveLength(1);
    const handle = getWallHandle(DEFAULT_WORKSPACE_ID)!;
    expect(handle.surfaceIds()).toEqual(['surface:a']);
    expect(handle.ownsSurface('surface:a')).toBe(true);
    expect(handle.ownsSurface('pane-elsewhere')).toBe(false);
  });

  it('unmounting leaves every PTY alive and every registry entry intact', async () => {
    // The two teardown verbs are explicit handle methods, never unmount
    // effects: a Wall unmounts on a reload, a StrictMode double-mount, and a
    // Workspace switch, and killing or releasing there would cost the user
    // every Session (`releaseSession` in `lib/src/lib/terminal-lifecycle.ts`).
    const killPty = vi.spyOn(fake, 'killPty');
    const dispose = vi.spyOn(terminalRegistry, 'disposeSession');
    const release = vi.spyOn(terminalRegistry, 'releaseSession');
    await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} />));
    await flush();
    const handle = getWallHandle(DEFAULT_WORKSPACE_ID)!;
    expect(handle.surfaceIds()).toEqual(['surface:a', 'surface:b']);

    await act(async () => root.render(<></>));
    await flush();

    expect(dispose).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(killPty).not.toHaveBeenCalled();
    // The handle deregisters, so nothing addresses the gone Wall — but the
    // Sessions it held are untouched.
    expect(getWallHandle(DEFAULT_WORKSPACE_ID)).toBeNull();
  });

  /** docs/specs/layout.md -> "Workspace tabs": what a tab's TODO pill (and
   *  blocked mark) does, and
   *  the destination its tooltip names before each click. */
  it('enters each TODO member in turn as a click on it would, reattaching a Door, never clearing a TODO', async () => {
    const onEvent = vi.fn();
    await act(async () => root.render(<Wall
      restoredLathLayout={{
        version: 1,
        tree: { root: { kind: 'split', dir: 'row', children: [
          { node: { kind: 'leaf', id: 'surface:a' }, weight: 0.25 },
          { node: { kind: 'leaf', id: 'surface:b' }, weight: 0.25 },
          { node: { kind: 'leaf', id: 'surface:browser-a' }, weight: 0.5 },
        ] } },
        leafMeta: {
          'surface:a': { component: 'terminal', tabComponent: 'terminal', title: 'shell' },
          'surface:b': { component: 'terminal', tabComponent: 'terminal', title: 'build' },
          'surface:browser-a': {
            component: 'browser',
            tabComponent: 'surface',
            title: 'example.com',
            params: { surfaceType: 'browser', renderMode: 'iframe', url: 'https://example.com' },
          },
        },
      }}
      initialDoors={[{ id: 'surface:door-a', title: 'A' }]}
      initialMode="command"
      onEvent={onEvent}
    />));
    await flush();
    const handle = getWallHandle(DEFAULT_WORKSPACE_ID)!;
    expect(handle.peekNextMember('todo')).toBeNull();
    expect(handle.surfaceIds()).toEqual(['surface:a', 'surface:b', 'surface:browser-a', 'surface:door-a']);
    setTerminalActivity('surface:b', { todo: true });
    setTerminalActivity('surface:door-a', { todo: true });
    // A browser Surface's TODO is the renderer's own.
    terminalRegistry.toggleSessionTodo('surface:browser-a');
    // A terminal is named as its header or Door shows it, over the stored title.
    await act(async () => { setTerminalUserTitle('surface:b', 'deploy watcher'); });
    try {
      const acknowledge = vi.spyOn(terminalRegistry, 'acknowledgeSession');
      const clearing = [
        vi.spyOn(fake, 'alertDismiss'), vi.spyOn(fake, 'alertClearTodo'), vi.spyOn(fake, 'alertToggleTodo'),
        vi.spyOn(terminalRegistry, 'dismissSessionAlert'), vi.spyOn(terminalRegistry, 'clearSessionTodo'),
        vi.spyOn(terminalRegistry, 'toggleSessionTodo'),
      ];
      const focus = vi.spyOn(terminalRegistry, 'focusSession');
      const last = (type: string) => onEvent.mock.calls.filter(([event]) => event.type === type).at(-1)?.[0];
      const next = async (kind: NextMemberKind = 'todo') => {
        let found: string | null = null;
        await act(async () => { found = handle.enterNextMember(kind); });
        await flush();
        await flushFrame();
        return found;
      };
      /** Passthrough on `id` with DOM focus asked for, as its click leaves it. */
      const entered = (id: string) => {
        expect(last('selectionChange')).toEqual({ type: 'selectionChange', id, kind: 'pane' });
        expect(last('modeChange')).toEqual({ type: 'modeChange', mode: 'passthrough' });
        expect(focus).toHaveBeenLastCalledWith(id, true);
        expect(acknowledge).toHaveBeenLastCalledWith(id);
      };

      // The peek names what the click then enters, as its header or Door shows it.
      expect(handle.peekNextMember('todo')).toBe('deploy watcher');
      expect(container.querySelector('[data-pane-title-for="surface:b"]')!.textContent).toContain('deploy watcher');
      expect(await next()).toBe('surface:b');
      entered('surface:b');
      expect(container.querySelector('[data-session-id="surface:b"][data-focused="true"]')).not.toBeNull();
      // From a passthrough pane the next is the one after it.
      expect(handle.peekNextMember('todo')).toBe('example.com');
      expect(await next()).toBe('surface:browser-a');
      // Its acknowledgement has no host entry to reach: the TODO stays.
      entered('surface:browser-a');
      // A Door is reattached into passthrough, as its click does.
      // An idle terminal is `<idle>` on screen, so in the tooltip too.
      expect(handle.peekNextMember('todo')).toBe('<idle>');
      expect(container.querySelector('[data-door-id="surface:door-a"]')!.textContent).toContain('<idle>');
      expect(await next()).toBe('surface:door-a');
      entered('surface:door-a');
      expect(container.querySelector('[data-door-id="surface:door-a"]')).toBeNull();
      expect(container.querySelector('[data-session-id="surface:door-a"][data-focused="true"]')).not.toBeNull();
      // Now a pane beside the one it left, it cycles on from where it stands.
      expect(handle.surfaceIds()).toEqual(['surface:a', 'surface:b', 'surface:browser-a', 'surface:door-a']);
      expect(await next()).toBe('surface:b');
      entered('surface:b');

      for (const verb of clearing) expect(verb).not.toHaveBeenCalled();
      const activity = terminalRegistry.getActivitySnapshot();
      expect(['surface:b', 'surface:browser-a', 'surface:door-a'].map((id) => activity.get(id)?.todo)).toEqual([true, true, true]);

      // With no TODO left it answers null and leaves mode and selection alone.
      setTerminalActivity('surface:b', {});
      setTerminalActivity('surface:door-a', {});
      terminalRegistry.clearLocalSurfaceActivity('surface:browser-a');
      const before = onEvent.mock.calls.length;
      acknowledge.mockClear();
      expect(handle.peekNextMember('todo')).toBeNull();
      expect(await next()).toBeNull();
      expect(onEvent.mock.calls.slice(before)).toEqual([]);
      expect(acknowledge).not.toHaveBeenCalled();

      // The blocked mark's kind: a blocked member, entered the same way.
      setTerminalActivity('surface:a', { phase: 'blocked' });
      expect(await next('blocked')).toBe('surface:a');
      entered('surface:a');
    } finally {
      terminalRegistry.clearLocalSurfaceActivity('surface:browser-a');
      resetTerminalPaneState('surface:a');
      resetTerminalPaneState('surface:b');
    }
  });

  it('names the command that drives a browser run by the other provider', async () => {
    hostBrowsers({ attach: async (request) => request.provider === 'playwright' ? { ok: true, stream: 4555 } : { ok: true } });
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
      await flush();
      let created: { ok: boolean; result?: { surfaceId: string } } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.browser,
            params: { provider: 'playwright', session: 'dormouse_pw_abc', cwd: '/tmp/project' },
            respond: (r: typeof created) => { created = r; },
          },
        }));
      });
      await flush();
      const pwId = created!.result!.surfaceId;
      expect(await dispatchResolveBrowser(pwId)).toEqual({
        ok: false,
        error: `surface '${pwId}' is not agent-browser rendered (render_mode: playwright-screencast) — drive it with dor playwright --surface ${pwId}`,
      });

      const abId = await dispatchAgentBrowser({ session: 'dormouse_1_default', wsPort: 4321 });
      let resolved: unknown;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.resolveBrowser,
            params: { provider: 'playwright', surface: abId },
            respond: (r: unknown) => { resolved = r; },
          },
        }));
      });
      await flush();
      expect(resolved).toEqual({
        ok: false,
        error: expect.stringMatching(/^surface '(surface:\d+)' is not playwright rendered \(render_mode: agent-browser-screencast\) — drive it with dor agent-browser --surface \1$/),
      });
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('refuses an https:// surface.iframe on a host that proxies, naming dor webview where the host has it, else dor agent-browser open', async () => {
    const respond = async (url: string) => {
      let response: { ok: boolean; error?: string } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: { method: SURFACE_CONTROL_METHODS.iframe, params: { url }, respond: (r: typeof response) => { response = r; } },
        }));
      });
      await flush();
      return response;
    };
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();

    // Without the proxy the raw frame shows it, so only a proxying host refuses.
    expect((await respond('https://example.com/'))?.ok).toBe(true);
    (fake as PlatformAdapter).createIframeProxyUrl = vi.fn(async () => ({ ok: true as const, url: 'http://127.0.0.1:61234/' }));
    expect(await respond('https://example.com/')).toEqual({
      ok: false,
      error: 'the embedded view frames http:// pages only — open it with dor agent-browser open https://example.com/',
    });
    expect((await respond('http://localhost:5173/'))?.ok).toBe(true);
    // A host with pane webviews names the command that shows it to a human.
    installPaneWebview(fake);
    expect(await respond('https://example.com/')).toEqual({
      ok: false,
      error: 'the embedded view frames http:// pages only — open it with dor webview https://example.com/',
    });
  });

  it('opens a new https:// tab from an iframe as an agent-browser pane bound to its launch', async () => {
    const launches: Array<(result: { ok: boolean; session?: string; stream?: number; error?: string }) => void> = [];
    const { requests } = hostBrowsers({ launch: () => new Promise((resolve) => { launches.push(resolve); }) });
    (fake as PlatformAdapter).createIframeProxyUrl = vi.fn(async () => ({ ok: true as const, url: 'http://127.0.0.1:61234/' }));
    const untouchedSpy = vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    try {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
      await flush();
      const iframe = await dispatchIframe('http://localhost:5173/');
      const openTab = async (url: string) => {
        await act(async () => {
          window.dispatchEvent(new MessageEvent('message', { origin: 'http://127.0.0.1:61234', source: container.querySelector('iframe')?.contentWindow ?? null, data: { __dormouse: 'open-window', url } }));
        });
        const button = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent === 'Open in agent-browser')!;
        await act(async () => { button.click(); });
        await flush();
      };

      const before = leafIds();
      await openTab('https://accounts.example/login');
      const [tab] = leafIds().filter((id) => !before.includes(id));
      expect(tab).toBeTruthy();
      expect(requests('launch')).toEqual([expect.objectContaining({
        provider: 'agent-browser', binding: {}, op: 'launch', url: 'https://accounts.example/login', headed: false,
      })]);
      // The pane is there at once; `dor agent-browser --surface` has nothing to drive until the launch names it.
      expect(await dispatchResolveBrowser(tab)).toMatchObject({ ok: false });
      await act(async () => { launches[0]({ ok: true, session: 'dormouse_1_gui-abc', stream: 4321 }); });
      await flush();
      expect(await dispatchResolveBrowser(tab)).toMatchObject({ ok: true, result: { binding: { session: 'dormouse_1_gui-abc' } } });

      // Nor can it be swapped back into an iframe that would refuse it.
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await act(async () => { getAgentBrowserScreenController(tab)?.actions.setRenderMode?.('iframe'); });
      await flush();
      expect(leafIds()).toContain(tab);
      expect(getAgentBrowserScreenController(tab)?.snapshot().renderMode).toBe('agent-browser-screencast');
      expect(warn).toHaveBeenCalledWith(`[dormouse] cannot swap surface '${tab}' to iframe: the embedded view frames http:// pages only`);

      // The swap judges the page on screen, as the Display modal does — here a
      // local http:// page, though params.url still names the https login.
      const real = getAgentBrowserScreenController(tab)!;
      const lookup = agentBrowserScreen.getAgentBrowserScreenController;
      // Stable objects, as the ScreenController contract requires.
      const shownChrome = { ...real.chrome(), url: 'http://localhost:5173/report' };
      const shownController = { ...real, chrome: () => shownChrome };
      const shown = vi.spyOn(agentBrowserScreen, 'getAgentBrowserScreenController').mockImplementation((id) => (
        id === tab ? shownController : lookup(id)));
      const beforeSwap = leafIds();
      await act(async () => { real.actions.setRenderMode?.('iframe'); });
      await flush();
      shown.mockRestore();
      expect(leafIds()).toEqual(beforeSwap);
      expect(getAgentBrowserScreenController(tab)?.chrome().url).toBe('http://localhost:5173/report');

      // A launch that fails takes its pane with it.
      const beforeFailure = leafIds();
      await openTab('https://other.example/');
      const [failed] = leafIds().filter((id) => !beforeFailure.includes(id));
      await act(async () => { launches[1]({ ok: false, error: 'agent-browser binary not found' }); });
      await flush();
      expect(leafIds()).not.toContain(failed);
      expect(leafIds()).toContain(iframe.id);
    } finally {
      untouchedSpy.mockRestore();
    }
  });

  it('names the Window that answered `dor list`, once the host has named it', async () => {
    // A caller needs a handle it can hand back, and with several Windows open
    // `window:1` names none of them (docs/specs/dor-cli.md -> "Handle Model").
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
    await flush();

    const list = async (): Promise<{ workspaceId: string; windowRef: string }> => {
      let listed: { result?: { workspaceId: string; windowRef: string } } | undefined;
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.list,
            params: {},
            respond: (r: typeof listed) => { listed = r; },
          },
        }));
      });
      await flush();
      return listed!.result!;
    };

    // A Window that never names itself, which is every host but standalone.
    expect(await list()).toMatchObject({ workspaceId: 'workspace:1', windowRef: 'window:1' });

    setWindowLabel('ws-3');
    expect(await list()).toMatchObject({ workspaceId: 'workspace:1', windowRef: 'window:ws-3' });
  });
});

describe('Wall session persistence: ownership filtering', () => {
  /** The pty-data handlers the Wall and the registry registered, invoked
   *  directly. Going through `FakePtyAdapter.writePty` would also move the alert
   *  manager, whose activity change marks the session dirty on its own — this
   *  isolates the ownership filter under test. */
  function capturePtyHandlers(): Array<(detail: { id: string; data: string; textData: string }) => void> {
    const handlers: Array<(detail: { id: string; data: string; textData: string }) => void> = [];
    const subscribe = fake.onPtyData.bind(fake);
    vi.spyOn(fake, 'onPtyData').mockImplementation((handler) => {
      handlers.push(handler as (detail: { id: string; data: string; textData: string }) => void);
      subscribe(handler);
    });
    return handlers;
  }

  it('marks a minimized Session\'s pty echo dirty, and ignores a foreign Session\'s', async () => {
    vi.useFakeTimers();
    try {
      const ptyHandlers = capturePtyHandlers();
      const saveState = vi.spyOn(fake, 'saveState');
      const settle = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      const echo = (id: string) => act(() => {
        ptyHandlers.forEach((handler) => handler({ id, data: '', textData: '' }));
      });

      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />);
      });
      await settle(0);
      await act(async () => {
        container.querySelector<HTMLElement>('[data-lath-leaf="surface:a"] [aria-label="Minimize"]')!.click();
      });
      // Past the debounce, so the commit's own save has landed and the tracker
      // is clean again.
      await settle(1_000);
      expect(container.querySelector('[data-door-id="surface:a"]')).not.toBeNull();
      saveState.mockClear();

      // The heartbeat writes only when something marked dirty.
      await settle(31_000);
      expect(saveState).not.toHaveBeenCalled();

      // Another Workspace's Session, fanned to this Wall by the adapter.
      await echo('pane-elsewhere');
      await settle(31_000);
      expect(saveState).not.toHaveBeenCalled();

      // The Door's own Session: its `untouched` flip rides this echo and nothing
      // else reports it, so the Wall has to hear it.
      await echo('surface:a');
      await settle(31_000);
      expect(saveState).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores an activity or pane-state change belonging to another Workspace', async () => {
    vi.useFakeTimers();
    try {
      const saveState = vi.spyOn(fake, 'saveState');
      const settle = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

      await act(async () => {
        root.render(<Wall initialPaneIds={['surface:a']} />);
      });
      // Past a heartbeat, so the mount's own dirty state has been written off.
      await settle(31_000);
      saveState.mockClear();

      // Both stores are Window-global. A change keyed to a foreign Surface must
      // not make this Wall rebuild its record — that is a `getCwd` per pane, on
      // every idle Workspace, every heartbeat.
      await act(async () => { setTerminalActivity('pane-elsewhere', { todo: true }); });
      await act(async () => { resetTerminalPaneState('pane-elsewhere'); });
      await settle(31_000);
      expect(saveState, 'foreign Surface').not.toHaveBeenCalled();

      await act(async () => { setTerminalActivity('surface:a', { todo: true }); });
      await settle(31_000);
      expect(saveState, 'own Surface').toHaveBeenCalled();
      saveState.mockClear();

      // An unkeyed notification is a store-wide reset, which every Wall takes.
      await act(async () => { clearTerminalActivity(); });
      await settle(31_000);
      expect(saveState, 'store-wide reset').toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * Engagement (`docs/specs/alert.md` -> Engagement): the Wall reports which
 * terminal Session it points the realm at, and which gestures acknowledge.
 */
describe('engagement', () => {
  function reportedFocus(report: ReturnType<typeof vi.spyOn>): string | null | undefined {
    return (report.mock.calls.at(-1)?.[0] as { focusId: string | null } | undefined)?.focusId;
  }

  /** A human at the window: the reporter sends focus only while present. */
  async function present(): Promise<void> {
    await act(async () => { window.dispatchEvent(new Event('pointermove')); });
  }

  async function key(name: string): Promise<void> {
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true })); });
  }

  async function commandMode(): Promise<void> {
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', code: 'AltLeft', location: 1, bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', code: 'AltRight', location: 2, bubbles: true }));
    });
  }

  beforeEach(() => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  it('points at the passthrough pane, and at nothing from command mode or a Door', async () => {
    const report = vi.spyOn(fake, 'alertEngagement');
    await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="passthrough" />));
    await flush();
    await present();
    expect(reportedFocus(report)).toBe('surface:a');

    await commandMode();
    expect(reportedFocus(report)).toBeNull();

    await act(async () => {
      container.querySelector('[data-lath-leaf="surface:b"] [data-session-id="surface:b"]')!
        .dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(reportedFocus(report)).toBe('surface:b');

    await key('m');
    await commandMode();
    await key('m');
    await flush();
    expect(container.querySelector('[data-door-id="surface:b"]')).not.toBeNull();
    expect(reportedFocus(report)).toBeNull();
  });

  it('points at the source while its terminal context is open, even from command mode', async () => {
    const report = vi.spyOn(fake, 'alertEngagement');
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="command" />));
    await flush();
    await present();
    expect(reportedFocus(report)).toBeNull();

    const header = container.querySelector<HTMLElement>('[data-pane-header-for="surface:a"]')!;
    await act(async () => { header.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 90 })); });
    expect(reportedFocus(report)).toBe('surface:a');
  });

  it('points at nothing from a browser Surface in passthrough', async () => {
    const report = vi.spyOn(fake, 'alertEngagement');
    await act(async () => root.render(<Wall
      restoredLathLayout={{
        version: 1,
        tree: { root: { kind: 'leaf', id: 'surface:browser-a' } },
        leafMeta: {
          'surface:browser-a': {
            component: 'browser',
            tabComponent: 'surface',
            title: 'example.com',
            params: { surfaceType: 'browser', renderMode: 'iframe', url: 'https://example.com' },
          },
        },
      }}
      initialMode="passthrough"
    />));
    await flush();
    await present();
    expect(reportedFocus(report)).toBeNull();
  });

  it('points at nothing from a hidden Workspace', async () => {
    const report = vi.spyOn(fake, 'alertEngagement');
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="passthrough" active={false} />));
    await flush();
    await present();
    expect(reportedFocus(report)).toBeNull();
  });

  it('acknowledges a click on a pane and a Door, but not a `d` reattach', async () => {
    const acknowledge = vi.spyOn(terminalRegistry, 'acknowledgeSession');
    await act(async () => root.render(
      <Wall initialPaneIds={['surface:a']} initialDoors={[{ id: 'surface:door-a', title: 'A' }]} initialMode="command" />,
    ));
    await flush();

    await act(async () => {
      container.querySelector('[data-session-id="surface:a"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(acknowledge.mock.calls).toEqual([['surface:a']]);

    await act(async () => { container.querySelector<HTMLElement>('[data-door-id="surface:door-a"] button')!.click(); });
    await flush();
    expect(container.querySelector('[data-lath-leaf="surface:door-a"]')).not.toBeNull();
    expect(acknowledge.mock.calls.at(-1)).toEqual(['surface:door-a']);

    // `m` leaves the new Door selected in command mode; `d` brings it back there.
    await commandMode();
    await key('m');
    await flush();
    expect(container.querySelector('[data-door-id="surface:door-a"]')).not.toBeNull();
    acknowledge.mockClear();
    await key('d');
    await flush();
    expect(container.querySelector('[data-door-id="surface:door-a"]')).toBeNull();
    expect(acknowledge).not.toHaveBeenCalled();
  });

  it('acknowledges Enter into a pane or through its Door, and zoom', async () => {
    const acknowledge = vi.spyOn(terminalRegistry, 'acknowledgeSession');
    await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />));
    await flush();

    await key('Enter');
    expect(acknowledge.mock.calls).toEqual([['surface:a']]);

    // `m` leaves the new Door selected; `Enter` reattaches it into passthrough.
    await commandMode();
    await key('m');
    await flush();
    expect(container.querySelector('[data-door-id="surface:a"]')).not.toBeNull();
    acknowledge.mockClear();
    await key('Enter');
    await flush();
    expect(container.querySelector('[data-lath-leaf="surface:a"]')).not.toBeNull();
    expect(acknowledge.mock.calls).toEqual([['surface:a']]);

    await commandMode();
    acknowledge.mockClear();
    await key('z');
    await flush();
    expect(container.querySelector('[data-lath-leaf="surface:a"] button[aria-label="Unzoom"]')).not.toBeNull();
    expect(acknowledge.mock.calls).toEqual([['surface:a']]);
  });

  it('acknowledges a zoom and an unzoom from the pane already in passthrough', async () => {
    const acknowledge = vi.spyOn(terminalRegistry, 'acknowledgeSession');
    await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="passthrough" />));
    await flush();

    await act(async () => { container.querySelector<HTMLElement>('[data-lath-leaf="surface:a"] button[aria-label="Zoom"]')!.click(); });
    await flush();
    expect(container.querySelector('[data-lath-leaf="surface:a"] button[aria-label="Unzoom"]')).not.toBeNull();
    expect(acknowledge.mock.calls).toEqual([['surface:a']]);

    await act(async () => { container.querySelector<HTMLElement>('[data-lath-leaf="surface:a"] button[aria-label="Unzoom"]')!.click(); });
    await flush();
    expect(container.querySelector('[data-lath-leaf="surface:a"] button[aria-label="Zoom"]')).not.toBeNull();
    expect(acknowledge.mock.calls).toEqual([['surface:a'], ['surface:a']]);
  });

  it('acknowledges the dev-server chip jumping to the terminal it names', async () => {
    const acknowledge = vi.spyOn(terminalRegistry, 'acknowledgeSession');
    await act(async () => root.render(<Wall
      restoredLathLayout={{
        version: 1,
        tree: { root: { kind: 'split', dir: 'row', children: [
          { node: { kind: 'leaf', id: 'surface:a' }, weight: 0.5 },
          { node: { kind: 'leaf', id: 'surface:browser-a' }, weight: 0.5 },
        ] } },
        leafMeta: {
          'surface:a': { component: 'terminal', tabComponent: 'terminal', title: 'pnpm dev' },
          'surface:browser-a': {
            component: 'browser',
            tabComponent: 'surface',
            title: 'localhost:5173',
            params: { surfaceType: 'browser', renderMode: 'iframe', url: 'http://localhost:5173/' },
          },
        },
      }}
      initialMode="command"
    />));
    await flush();
    await act(async () => { setDevServerResolution(5173, { paneId: 'surface:a', fallbackTitle: 'pnpm dev' }); });
    try {
      const chip = container.querySelector<HTMLButtonElement>('button[aria-label^="Focus pnpm dev"]');
      expect(chip).not.toBeNull();

      await act(async () => { chip!.click(); });
      expect(acknowledge.mock.calls).toEqual([['surface:a']]);
    } finally {
      setDevServerResolution(5173, null);
    }
  });

  it('acknowledges no spawn, no split, and no raw frame taking focus', async () => {
    const acknowledge = vi.spyOn(terminalRegistry, 'acknowledgeSession');
    await act(async () => root.render(<Wall
      restoredLathLayout={{
        version: 1,
        tree: { root: { kind: 'leaf', id: 'surface:browser-a' } },
        leafMeta: {
          'surface:browser-a': {
            component: 'browser',
            tabComponent: 'surface',
            title: 'example.com',
            params: { surfaceType: 'browser', renderMode: 'iframe', url: 'https://example.com' },
          },
        },
      }}
      initialMode="command"
    />));
    await flush();

    // Focus alone reaching a frame with no shim enters it, and is no gesture.
    const frame = container.querySelector('iframe')!;
    const activeElement = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(frame);
    await act(async () => { window.dispatchEvent(new Event('blur')); });
    activeElement.mockRestore();
    expect(container.querySelector('[data-lath-leaf="surface:browser-a"]')).not.toBeNull();
    await commandMode();

    await key('|');
    await flush();
    await act(async () => { window.dispatchEvent(new CustomEvent('dormouse:new-terminal', { detail: {} })); });
    await flush();
    expect(container.querySelectorAll('[data-lath-leaf]')).toHaveLength(3);
    expect(acknowledge).not.toHaveBeenCalled();
  });

  it('moves focus to a Surface `dor` reveals without acknowledging it', async () => {
    const toolId = 'tool-revealed';
    terminalRegistry.applyTerminalSemanticEvents(toolId, [
      { type: 'commandLine', commandLine: 'pnpm storybook' },
      { type: 'commandStart' },
    ]);
    (fake as FakePtyAdapter & Pick<PlatformAdapter, 'toolControl'>).toolControl = vi.fn(async () => okToolLookup(['/repo']));
    const acknowledge = vi.spyOn(terminalRegistry, 'acknowledgeSession');
    const report = vi.spyOn(fake, 'alertEngagement');
    try {
      await act(async () => root.render(
        <Wall
          initialPaneIds={['surface:a']}
          initialDoors={[{
            id: toolId,
            title: 'storybook',
            component: 'tool',
            tabComponent: 'tool',
            params: {
              surfaceType: 'tool', command: 'pnpm storybook', cwd: '/repo', toolName: 'storybook',
              toolRender: 'iframe', toolPort: 'announced', toolKey: ['storybook', '/repo'],
            },
          }]}
          initialMode="command"
        />,
      ));
      await flush();
      await present();
      await act(async () => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', {
          detail: {
            method: SURFACE_CONTROL_METHODS.tool,
            params: { name: 'storybook', cwd: '/repo', minimized: false, fresh: false, focus: true },
            respond: () => {},
          },
        }));
      });
      await flush();

      expect(container.querySelector(`[data-lath-leaf="${toolId}"]`)).not.toBeNull();
      expect(reportedFocus(report)).toBe(toolId);
      expect(acknowledge).not.toHaveBeenCalled();
    } finally {
      act(() => terminalRegistry.removeTerminalPaneState(toolId));
    }
  });
});

it('recedes every other pane while a context is open and restores them as it exits', async () => {
  await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="passthrough" />));
  await flush();
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = query => ({ ...originalMatchMedia(query), matches: false });
  try {
    const receded = () => [...container.querySelectorAll<HTMLElement>('[data-lath-leaf][data-receded]')].map(leaf => leaf.dataset.lathLeaf);
    expect(receded()).toEqual([]);
    act(() => container.querySelector('[data-pane-header-for="surface:a"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
    await flush();
    expect(receded()).toEqual(['surface:b']);
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Close terminal context"]')!.click());
    // The exit is still playing, and the peers are already back.
    expect(container.querySelector('[data-terminal-context]')?.hasAttribute('inert')).toBe(true);
    expect(receded()).toEqual([]);
  } finally {
    window.matchMedia = originalMatchMedia;
  }
});

it('moves a retained aux terminal without resizing or replacing its source, and remembers the manual side for the terminal', async () => {
  const retained: auxTerminals.AuxTerminal = { id: 'surface:placement-aux', parentId: 'surface:placement-source' };
  vi.spyOn(auxTerminals, 'getAux').mockImplementation(id => id === 'surface:placement-source' ? retained : undefined);
  const openAux = vi.spyOn(auxTerminals, 'openAux').mockResolvedValue(retained);
  await act(async () => root.render(<Wall initialPaneIds={['surface:placement-source']} initialMode="command" />));
  await flush();
  const source = container.querySelector<HTMLElement>('[data-lath-leaf="surface:placement-source"]')!;
  const sourceStyle = source.getAttribute('style');
  const open = async () => {
    act(() => container.querySelector('[data-pane-header-for="surface:placement-source"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
    await flush();
  };
  await open();
  const menu = container.querySelector<HTMLElement>('[data-terminal-context]')!;
  // Right-click opens properties; the aux terminal waits for its first showing.
  expect(menu.dataset.contextMode).toBe('properties');
  expect(openAux).not.toHaveBeenCalled();
  await act(async () => menu.querySelector<HTMLButtonElement>('[aria-label="Show aux terminal"]')!.click());
  await flush();
  expect(menu.dataset.contextMode).toBe('aux');
  const terminal = menu.querySelector('[data-aux-terminal]');
  expect(terminal).not.toBeNull();
  act(() => menu.querySelector<HTMLButtonElement>('[aria-label="Place context at bottom"]')!.click());
  expect(menu.dataset.contextSide).toBe('bottom');
  expect(menu.querySelector('[data-aux-terminal]')).toBe(terminal);
  expect(openAux).toHaveBeenCalledTimes(1);
  expect(source.getAttribute('style')).toBe(sourceStyle);
  expect(container.querySelector('[data-lath-leaf="surface:placement-source"]')).toBe(source);
  act(() => menu.querySelector<HTMLButtonElement>('[aria-label="Close terminal context"]')!.click());
  await flush();
  const context = () => container.querySelector<HTMLElement>('[data-terminal-context]')!;
  const close = async () => {
    act(() => context().querySelector<HTMLButtonElement>('[aria-label="Close terminal context"]')!.click());
    await flush();
  };
  // Properties never open below, the remembered side notwithstanding.
  await open();
  expect(context().dataset.contextMode).toBe('properties');
  expect(context().dataset.contextSide).toBe('top');
  await close();
  // The terminal, opened as itself, goes where it was put.
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '!', bubbles: true, cancelable: true })); });
  await flush();
  expect(context().dataset.contextMode).toBe('aux');
  expect(context().dataset.contextSide).toBe('bottom');
});


it.each(['command', 'passthrough'] as const)('answers the properties\' keys after a right-click opening in %s mode, passing none to the terminal or the Wall', async mode => {
  await act(async () => root.render(<Wall initialPaneIds={['surface:mouse']} initialMode={mode} />));
  await flush();
  const write = vi.spyOn(fake, 'writePty');
  const todo = vi.spyOn(terminalRegistry, 'toggleSessionTodo');
  const focus = vi.spyOn(terminalRegistry, 'focusSession');
  // The right press enters the pane before its contextmenu opens the context; the terminal's deferred focus must not take the keyboard back.
  const header = container.querySelector('[data-pane-header-for="surface:mouse"]')!;
  act(() => { header.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true, cancelable: true })); });
  act(() => header.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
  await flush();
  await flushFrame();
  const context = container.querySelector<HTMLElement>('[data-terminal-context]')!;
  expect(context.contains(document.activeElement)).toBe(true);
  expect(focus).not.toHaveBeenCalledWith('surface:mouse', true);
  expect(context.textContent).toContain('[T]ODO');
  // `t` is the Wall's TODO key too, so one toggle means only the context answered.
  const key = new KeyboardEvent('keydown', { key: 't', code: 'KeyT', bubbles: true, cancelable: true });
  await act(async () => { document.activeElement!.dispatchEvent(key); });
  expect(key.defaultPrevented).toBe(true);
  // Held, it acts once, on its release, which reaches nothing the key moved focus to.
  const target = document.activeElement!;
  const repeat = new KeyboardEvent('keydown', { key: 't', code: 'KeyT', repeat: true, bubbles: true, cancelable: true });
  await act(async () => { target.dispatchEvent(repeat); });
  expect(repeat.defaultPrevented).toBe(true);
  expect(todo).not.toHaveBeenCalled();
  const released = vi.fn();
  target.addEventListener('keyup', released);
  await act(async () => { target.dispatchEvent(new KeyboardEvent('keyup', { key: 't', code: 'KeyT', bubbles: true })); });
  expect(todo).toHaveBeenCalledExactlyOnceWith('surface:mouse');
  expect(released).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it.each(['command', 'passthrough'] as const)('swallows a held Enter\'s repeats and release after it presses a control that closes the context, in %s mode', async mode => {
  await act(async () => root.render(<Wall initialPaneIds={['surface:mouse']} initialMode={mode} />));
  await flush();
  const header = container.querySelector('[data-pane-header-for="surface:mouse"]')!;
  act(() => { header.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true, cancelable: true })); });
  act(() => header.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
  await flush();
  await flushFrame();
  const close = container.querySelector<HTMLButtonElement>('[aria-label="Close terminal context"]')!;
  act(() => close.focus());
  const press = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true });
  await act(async () => { close.dispatchEvent(press); });
  expect(press.defaultPrevented).toBe(false);
  await act(async () => { close.click(); });
  await flush();
  await flushFrame();
  expect(container.querySelector('[data-terminal-context]:not([inert])')).toBeNull();
  // The terminal takes the focus back; whatever holds it now hears neither the repeats nor the release.
  const target = document.activeElement!;
  const reached = vi.fn();
  target.addEventListener('keydown', reached);
  target.addEventListener('keyup', reached);
  const repeat = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', repeat: true, bubbles: true, cancelable: true });
  await act(async () => { target.dispatchEvent(repeat); });
  expect(repeat.defaultPrevented).toBe(true);
  await act(async () => { target.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true })); });
  expect(reached).not.toHaveBeenCalled();
});

describe('a context on a pane other than the selected one', () => {
  async function selectB() {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="passthrough" />));
    await flush();
    act(() => { container.querySelector('[data-pane-header-for="surface:b"]')!.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true })); });
    await flushFrame();
    return vi.spyOn(terminalRegistry, 'focusSession');
  }
  async function escape() {
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })); });
    await flush();
    await flushFrame();
  }

  it('selects the pane on a right press on its title, past the rename guard', async () => {
    const focus = await selectB();
    const title = container.querySelector('[data-pane-title-for="surface:a"]')!;
    act(() => { title.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true, cancelable: true })); });
    act(() => { title.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
    await flush();
    await flushFrame();
    expect(container.querySelector('[data-terminal-context]')!.contains(document.activeElement)).toBe(true);
    expect(focus).not.toHaveBeenCalled();
    await escape();
    expect(focus).toHaveBeenLastCalledWith('surface:a', true);
  });

  it('hands the keyboard back to the selected pane when it closes, never to the body', async () => {
    // Full motion, so the closing context still holds the focus, inert, when the frame comes.
    const reduced = globalThis.matchMedia;
    globalThis.matchMedia = ((query: string) => ({ ...reduced(query), matches: false })) as typeof matchMedia;
    const focus = await selectB();
    // A contextmenu with no press before it leaves the selection where it was.
    act(() => { container.querySelector('[data-pane-header-for="surface:a"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
    await flush();
    await flushFrame();
    expect(container.querySelector('[data-terminal-context]')!.contains(document.activeElement)).toBe(true);
    await escape();
    expect(container.querySelector('[data-terminal-context][inert]')).not.toBeNull();
    expect(focus).toHaveBeenLastCalledWith('surface:b', true);
  });
});

it('focuses a pane entered while a context was already open, as one its port launch created', async () => {
  await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialMode="command" />));
  await flush();
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true, cancelable: true })); });
  await flush();
  expect(container.querySelector('[data-terminal-context]')).not.toBeNull();
  const focus = vi.spyOn(terminalRegistry, 'focusSession');
  act(() => getWallHandle(DEFAULT_WORKSPACE_ID)!.focusSurface('surface:b', false));
  await flushFrame();
  expect(focus).toHaveBeenCalledWith('surface:b', true);
});

async function startAuxReset() {
  const parentId = 'surface:reset';
  let aux: auxTerminals.AuxTerminal | undefined = { id: 'surface:reset-aux-1', parentId };
  const opening = Promise.withResolvers<auxTerminals.AuxTerminal>();
  vi.spyOn(auxTerminals, 'getAux').mockImplementation(id => id === parentId ? aux : undefined);
  vi.spyOn(auxTerminals, 'openAux').mockImplementation(async () => aux ?? opening.promise);
  vi.spyOn(auxTerminals, 'resetAux').mockImplementation(async () => { aux = undefined; auxTerminals.notifyAuxTerminals(); });
  const focus = vi.spyOn(terminalRegistry, 'focusSession');
  await act(async () => root.render(<Wall initialPaneIds={[parentId, 'surface:another']} initialMode="command" />));
  await flush();
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '!', bubbles: true, cancelable: true })); });
  await flush();
  await flushFrame();
  expect(focus).toHaveBeenCalledWith('surface:reset-aux-1', true);
  const context = container.querySelector<HTMLElement>('[data-terminal-context]')!;
  const click = async (label: string) => {
    await act(async () => context.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());
    await flush();
  };
  await click('Reset aux terminal');
  await click('Discard and reset');
  const finish = async () => {
    await act(async () => {
      aux = { id: 'surface:reset-aux-2', parentId };
      auxTerminals.notifyAuxTerminals();
      opening.resolve(aux);
    });
    await flushFrame();
  };
  return { click, finish, focus };
}

it('focuses the fresh aux terminal after a reset', async () => {
  const { finish, focus } = await startAuxReset();
  await finish();
  expect(focus).toHaveBeenLastCalledWith('surface:reset-aux-2', true);
});

it.each(['the same', 'another'])('leaves properties open on %s pane when an aux reset finishes late', async which => {
  const { click, finish, focus } = await startAuxReset();
  // Leave the confirmation while the host is still finding the new shell's directory.
  act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await flush();
  if (which === 'the same') await click('Show properties');
  else {
    await click('Close terminal context');
    act(() => { container.querySelector('[data-pane-header-for="surface:another"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })); });
    await flush();
  }
  const mode = () => container.querySelector<HTMLElement>('[data-terminal-context]')!.dataset.contextMode;
  expect(mode()).toBe('properties');
  focus.mockClear();
  await finish();
  expect(mode()).toBe('properties');
  expect(focus).not.toHaveBeenCalled();
});

it('keeps focus out of an inactive Workspace when an aux reset finishes late', async () => {
  const { finish, focus } = await startAuxReset();
  await act(async () => root.render(<Wall initialPaneIds={['surface:reset', 'surface:another']} initialMode="command" active={false} />));
  focus.mockClear();
  await finish();
  expect(focus).not.toHaveBeenCalledWith('surface:reset-aux-2', true);
});

it('labels the properties\' keys for every opening, and takes `!` into the aux terminal, focus there meaning passthrough', async () => {
  const aux: auxTerminals.AuxTerminal = { id: 'surface:keys-aux', parentId: 'surface:keys' };
  vi.spyOn(auxTerminals, 'getAux').mockImplementation(id => id === 'surface:keys' ? aux : undefined);
  vi.spyOn(auxTerminals, 'openAux').mockResolvedValue(aux);
  const focus = vi.spyOn(terminalRegistry, 'focusSession');
  const onEvent = vi.fn();
  await act(async () => root.render(<Wall initialPaneIds={['surface:keys']} initialMode="command" onEvent={onEvent} />));
  await flush();
  const context = () => container.querySelector<HTMLElement>('[data-terminal-context]');
  const key = (init: KeyboardEventInit, target: EventTarget = window) => act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })); });
  const close = async () => {
    await act(async () => context()!.querySelector<HTMLButtonElement>('[aria-label="Close terminal context"]')!.click());
    await flush();
    await flushFrame();
  };
  const modes = () => onEvent.mock.calls.filter(([event]) => event.type === 'modeChange').map(([event]) => event.mode);
  await key({ key: '?' });
  await flush();
  expect(context()!.dataset.contextMode).toBe('properties');
  expect(context()!.textContent).toContain('[s]');
  await close();
  // A right-click opening has the same keys.
  act(() => container.querySelector('[data-pane-header-for="surface:keys"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
  await flush();
  expect(context()!.dataset.contextMode).toBe('properties');
  expect(context()!.textContent).toContain('[s]');
  await close();

  focus.mockClear();
  await key({ key: '!' });
  await flush();
  await flushFrame();
  expect(context()!.dataset.contextMode).toBe('aux');
  // Each opening tells the embedder, in the mode it opened on.
  expect(onEvent.mock.calls.filter(([event]) => event.type === 'contextOpen').map(([event]) => event)).toEqual([
    { type: 'contextOpen', id: 'surface:keys', mode: 'properties' },
    { type: 'contextOpen', id: 'surface:keys', mode: 'properties' },
    { type: 'contextOpen', id: 'surface:keys', mode: 'aux' },
  ]);
  // The aux terminal takes the keyboard, which is passthrough; the source takes none.
  expect(focus).toHaveBeenCalledWith('surface:keys-aux', true);
  const terminal = context()!.querySelector('[data-aux-terminal]')!;
  await act(async () => { terminal.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); });
  await flushFrame();
  expect(modes().at(-1)).toBe('passthrough');
  expect(focus).not.toHaveBeenCalledWith('surface:keys', true);

  // The mode-exit gesture leaves the terminal for the context's controls.
  await key({ key: 'Alt', code: 'AltLeft', location: 1, altKey: true }, terminal);
  await key({ key: 'Alt', code: 'AltRight', location: 2, altKey: true }, terminal);
  expect(modes().at(-1)).toBe('command');
  expect(document.activeElement).toBe(context());
});

it('cancels an interrupted leader without leaving passthrough', async () => {
  await act(async () => root.render(<Wall initialPaneIds={['surface:a']} initialMode="passthrough" />));
  await flush();
  const press = (key: string, code: string) => act(async () => {
    (document.activeElement ?? window).dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true }));
  });
  await press('Alt', 'AltLeft');
  await press('I', 'KeyI');
  await press('Alt', 'AltRight');
  expect(container.querySelector('[data-session-id="surface:a"]')?.getAttribute('data-focused')).toBe('true');
  // Cancellation only drops the pending gesture; a fresh pair still works.
  await press('Alt', 'AltLeft');
  await press('Alt', 'AltRight');
  expect(container.querySelector('[data-session-id="surface:a"]')?.getAttribute('data-focused')).toBe('false');
});

// Its own ids: when a Surface last took focus outlives its Wall, keyed by id.
it('lists when each pane last took focus, and records none while its Workspace is inactive', async () => {
  const list = async () => {
    const respond = vi.fn();
    await act(async () => dispatchDorControlRequest({ requestId: 'focused-at', surfaceId: 'surface:fa', method: 'surface.list', params: {} }, respond));
    await flush();
    return Object.fromEntries(respond.mock.calls[0][0].result.surfaces.map((s: { id: string; focusedAt?: number }) => [s.id, s.focusedAt]));
  };
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  try {
    await act(async () => root.render(<Wall initialPaneIds={['surface:fa', 'surface:fb']} active={false} />));
    expect(await list()).toEqual({ 'surface:fa': undefined, 'surface:fb': undefined });
    await act(async () => root.render(<Wall initialPaneIds={['surface:fa', 'surface:fb']} />));
    const selected = Object.entries(await list()).filter(([, at]) => at === 1000).map(([id]) => id);
    expect(selected).toHaveLength(1);
    now.mockReturnValue(2000);
    const other = selected[0] === 'surface:fa' ? 'surface:fb' : 'surface:fa';
    await act(async () => dispatchDorControlRequest({ requestId: 'focus', surfaceId: 'surface:fa', method: 'surface.set', params: { surfaces: [other], focus: true } }, vi.fn()));
    await flush();
    expect(await list()).toEqual({ [selected[0]]: 1000, [other]: 2000 });
  } finally {
    now.mockRestore();
  }
});

describe('dor from aux terminals', () => {
  async function issue(method: string, params: Record<string, unknown> = {}, auxParentId = 'surface:a') {
    const respond = vi.fn();
    await act(async () => dispatchDorControlRequest({
      requestId: `aux-${method}`, surfaceId: 'surface:aux-a', auxParentId, method, params,
    }, respond));
    await flush();
    return respond;
  }
  const expectStatus = (respond: ReturnType<typeof vi.fn>, status: string, extra = {}) =>
    expect(respond).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ status, ...extra }) }));

  it("splits from the source using the aux terminal's directory, while aux terminals remain absent from discovery", async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} />));
    terminalRegistry.seedTerminalManualCwd('surface:a', '/source');
    const response = await issue('surface.split', { direction: 'right', cwd: '/aux', focus: false });
    const created = response.mock.calls[0][0].result.surfaceId;
    expect(pendingShellOpts.get(created)?.cwd).toBe('/aux');
    expect(leafCount()).toBe(3);
    const listed = await issue('surface.list');
    expect(listed.mock.calls[0][0].result.surfaces.map((s: { id: string }) => s.id))
      .toEqual(expect.arrayContaining(['surface:a', 'surface:b', created]));
    expect(listed.mock.calls[0][0].result.surfaces.some((s: { id: string }) => s.id === 'surface:aux-a')).toBe(false);
  });

  it("names the aux terminal's source when it is hidden instead of placing beside focus", async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} />));
    act(() => container.querySelector<HTMLButtonElement>('[data-lath-leaf="surface:a"] [aria-label="Minimize"]')!.click());
    await flush();
    const response = await issue('surface.iframe', { url: 'http://localhost:8080' });
    expect(response).toHaveBeenCalledWith({ ok: false, error: "The aux terminal's source Surface is not available for placement" });
    expect(leafCount()).toBe(1);
  });

  it('preserves an untouched placement target when creating an iframe', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
    const response = await issue('surface.iframe', { url: 'http://localhost:8080' });
    expectStatus(response, 'created');
    expect(leafCount()).toBe(2);
    expect(container.querySelector('[data-session-id="surface:a"]')).not.toBeNull();
  });

  it('preserves an explicitly selected untouched target in a foreign Workspace', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
    const response = await issue('surface.iframe', { url: 'http://localhost:8080', workspace: 'workspace:1', surface: 'surface:a' }, 'foreign-parent');
    expectStatus(response, 'created');
    expect(leafCount()).toBe(2);
  });

  it.each(['agent-browser', 'playwright'] as const)('creates and reuses a %s browser without replacing the source', async provider => {
    hostBrowsers();
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
    const params = { provider, key: 'aux-browser', session: 'aux-browser', cwd: '/aux',
      initialViewport: { mode: 'fixed', width: 800, height: 600, deviceScaleFactor: 1 } };
    const response = await issue('surface.browser', params);
    await waitUntil(() => response.mock.calls.length > 0);
    expectStatus(response, 'created');
    const second = await issue('surface.browser', params);
    await waitUntil(() => second.mock.calls.length > 0);
    expectStatus(second, 'existing');
    expect(leafCount()).toBe(2);
  });

  it.each(['surface.read', 'surface.send', 'surface.await', 'surface.kill', 'surface.move', 'surface.resolveOpen', 'surface.resolveBrowser', 'surface.split'])(
    'rejects explicit aux terminal self for %s before the handler can act', async method => {
      await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
      const response = await issue(method, { surface: 'surface:self' });
      expect(response).toHaveBeenCalledWith({ ok: false, error: expect.stringContaining('not public Surface targets') });
      expect(leafCount()).toBe(1);
    },
  );

  it("rejects explicit aux terminal self as dor set's first Surface", async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
    const response = await issue('surface.set', { surfaces: ['surface:self'], focus: false, todo: true });
    expect(response).toHaveBeenCalledWith({ ok: false, error: expect.stringContaining('not public Surface targets') });
  });

  it.each(['tool', 'open', 'preview'] as const)('places a new %s in a separate pane, even if the aux terminal was promoted before lookup finished', async verb => {
    // The origin was captured while auxiliary. By dispatch its Session is a
    // primary leaf, with a naked invocation eligible for takeover otherwise.
    Object.assign(fake, { toolControl: vi.fn(async () => okToolLookup(null)) });
    const controller = new AbortController();
    await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:aux-a']} />));
    terminalRegistry.seedTerminalManualCwd('surface:aux-a', '/repo');
    reportRunning('surface:aux-a', verb === 'tool' ? 'dor tool storybook' : 'dor open README.md');
    const response = vi.fn();
    await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
      requestId: 'aux-tool', method: 'surface.tool', surfaceId: 'surface:aux-a', auxParentId: 'surface:a',
      params: { cwd: '/repo', ...(verb === 'tool' ? { name: 'storybook' } : { file: '/repo/README.md', preview: verb === 'preview' }) },
      signal: controller.signal, respond: response,
    } })));
    await flush();
    const created = Array.from(container.querySelectorAll('[data-lath-leaf]')).map(el => el.getAttribute('data-lath-leaf')!)
      .find(id => id !== 'surface:a' && id !== 'surface:aux-a');
    try {
      expect(created).toBeDefined();
      act(() => promptBack(created!));
      await waitUntil(() => response.mock.calls.length > 0);
      expectStatus(response, 'created', { surfaceId: created });
      expect(container.querySelector('[data-session-id="surface:aux-a"]')).not.toBeNull();
    } finally { await act(async () => { controller.abort(); }); }
  });

  it('reuses an ordinary ensure match from an aux terminal', async () => {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
    act(() => {
      terminalRegistry.applyTerminalSemanticEvents('surface:a', [{ type: 'cwd', cwd: terminalRegistry.cwdFromOsc633('/aux')! }]);
      reportRunning('surface:a', 'pnpm dev');
    });
    const response = await issue('surface.ensure', { command: ['pnpm', 'dev'], cwd: '/aux' });
    expect(response).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ status: 'existing', surfaceId: 'surface:a' }) }));
    expect(leafCount()).toBe(1);
  });
});

it('starts a split in the invoking directory, inheriting its reference only without one', async () => {
  await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
  act(() => terminalRegistry.applyTerminalSemanticEvents('surface:a', [{ type: 'cwd', cwd: terminalRegistry.cwdFromOsc633('/source')! }]));
  for (const [cwd, expected] of [['/invoked', '/invoked'], [undefined, '/source']] as const) {
    const respond = vi.fn();
    await act(async () => dispatchDorControlRequest({ requestId: `split-${expected}`, surfaceId: 'surface:a',
      method: 'surface.split', params: { direction: 'right', cwd, surface: 'surface:a', focus: false } }, respond));
    await flush();
    expect(pendingShellOpts.get(respond.mock.calls[0][0].result.surfaceId)?.cwd).toBe(expected);
  }
});

describe('a $TARGET Tool launched by name, through the real Tool host', () => {
  let dir = '';
  const launched: string[] = [];
  /** Cancels every request a test left waiting on the shared launch queue. */
  let requests: AbortController;

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'dor-tool-target-')));
    await mkdir(join(dir, 'user'));
    await mkdir(join(dir, 'project'));
    await writeFile(join(dir, 'user', 'dormouse.yml'), 'tools:\n  md:\n    run: [glow, $TARGET]\n    prespawn_dedupe: [$TARGET]\n');
    await writeFile(join(dir, 'project', 'dormouse.yml'), 'tools:\n  pv:\n    run: [glow, $TARGET]\n');
    await writeFile(join(dir, 'x.md'), '# x');
    await writeFile(join(dir, 'project', 'y.md'), '# y');
    const host = createToolHost({ userConfigPath: join(dir, 'user', 'dormouse.yml') });
    Object.assign(fake, { toolControl: (request: ToolHostRequest) => host.handle(request) });
    vi.spyOn(terminalStateStore, 'isPaneOscDriven').mockReturnValue(true);
    vi.spyOn(terminalStateStore, 'hasLaunchPrompt').mockReturnValue(true);
    // Surface ids restart every test, and a launch waits for its fresh pane to
    // be idle: drop the pane state earlier tests left on the ids it reuses.
    for (let n = 1; n <= 4; n++) terminalRegistry.removeTerminalPaneState(`surface:${n}`);
    requests = new AbortController();
    await act(async () => root.render(<Wall initialPaneIds={['surface:a']} />));
    await flush();
  });

  afterEach(async () => {
    await act(async () => { requests.abort(); await new Promise(resolve => setTimeout(resolve, 125)); });
    for (const id of launched.splice(0)) {
      pendingShellOpts.delete(id);
      act(() => terminalRegistry.removeTerminalPaneState(id));
    }
    await rm(dir, { recursive: true, force: true });
  });

  /** Launch from no caller, so the Tool splits; its answer once given. */
  async function launch(params: Record<string, unknown>): Promise<{ status: string; surfaceId: string; command: string }> {
    const respond = vi.fn();
    await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
      requestId: crypto.randomUUID(), method: SURFACE_CONTROL_METHODS.tool, params: { cwd: dir, ...params }, signal: requests.signal, respond,
    } })));
    await waitUntil(() => respond.mock.calls.length > 0);
    expect(respond.mock.calls[0][0]).toMatchObject({ ok: true });
    const result = respond.mock.calls[0][0].result;
    launched.push(result.surfaceId);
    return result;
  }

  /** The command starts in `dir`, releasing the launch queue. */
  const started = (id: string, command: string) => act(() => {
    terminalRegistry.seedTerminalManualCwd(id, dir);
    reportRunning(id, command);
  });

  async function savedParams(id: string): Promise<Record<string, unknown>> {
    await act(async () => window.dispatchEvent(new Event('pagehide')));
    await flush();
    return (fake.getState() as { lathLayout: { leafMeta: Record<string, { params: Record<string, unknown> }> } }).lathLayout.leafMeta[id].params;
  }

  const identityOf = (params: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(params).filter(([name]) => browserSurface.TOOL_IDENTITY_PARAMS.has(name)));

  it('records the canonical target, naming the Surface after its file and saving it, with the params `dor open --tool` gives', async () => {
    const target = join(dir, 'x.md');
    const named = await launch({ name: 'md', args: ['./x.md'] });
    expect(named.status).toBe('created');
    started(named.surfaceId, named.command);
    const params = await savedParams(named.surfaceId);
    expect(params).toMatchObject({ toolName: 'md', toolScope: 'user', toolTarget: target, toolKey: ['md', target] });
    expect(toolSemanticName(params)).toBe('x.md');
    expect((fake.getState() as PersistedSession).panes.find(pane => pane.id === named.surfaceId)?.tool?.target).toBe(target);

    // The same Tool and file opened is the same Surface, and a fresh one has the same identity, but for what its caller passed.
    expect(await launch({ file: 'x.md', tool: 'md' })).toMatchObject({ status: 'existing', surfaceId: named.surfaceId });
    const opened = await launch({ file: 'x.md', tool: 'md', fresh: true });
    expect(opened.status).toBe('created');
    started(opened.surfaceId, opened.command);
    expect(params.toolLaunch).toEqual({ cwd: dir, args: ['./x.md'] });
    expect(identityOf(await savedParams(opened.surfaceId))).toEqual({ ...identityOf(params), toolLaunch: { cwd: dir } });
  });

  it('records the target of a project Tool approved after its launch', async () => {
    const target = join(dir, 'project', 'y.md');
    const pending = await launch({ name: 'pv', args: ['y.md'], cwd: join(dir, 'project') });
    expect(pending.status).toBe('pending');
    const mint = fake.mintToolLaunch.bind(fake);
    let command = '';
    let release: (() => void) | undefined;
    vi.spyOn(fake, 'mintToolLaunch').mockImplementation((id, line) => new Promise(resolve => {
      command = line;
      release = () => resolve(mint(id, line));
    }));
    const allow = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Always allow for folder'))!;
    await act(async () => allow.click());
    await waitUntil(() => release !== undefined);
    // Saved as a plain terminal until its line is written.
    await act(async () => window.dispatchEvent(new Event('pagehide')));
    await flush();
    expect((fake.getState() as { lathLayout: { leafMeta: Record<string, unknown> } }).lathLayout.leafMeta[pending.surfaceId]).toMatchObject({ component: 'terminal' });
    await act(async () => release!());
    started(pending.surfaceId, command);
    expect(await savedParams(pending.surfaceId)).toMatchObject({ toolName: 'pv', toolTarget: target, toolArgv: ['glow', target] });
  });
});

/** `dor set` (`docs/specs/dor-cli.md` -> "dor set"). */
describe('dor set', () => {
  type Row = { id: string; view: string; focused: boolean; title: string; todo: boolean; ringing: boolean; preview?: boolean };
  type Answer = { ok: boolean; error?: string; result?: { surfaces: Row[] } };
  const request = async (method: string, params: Record<string, unknown>) => {
    let response: Answer | undefined;
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', {
        detail: { method, params, respond: (r: Answer) => { response = r; } },
      }));
    });
    await flush();
    await flushFrame();
    return response!;
  };
  const set = (surfaces: string[], properties: Record<string, unknown>) => request(SURFACE_CONTROL_METHODS.set, { surfaces, focus: false, ...properties });
  const rows = async () => Object.fromEntries((await request(SURFACE_CONTROL_METHODS.list, {})).result!.surfaces.map((row) => [row.id, row]));
  const views = async () => Object.fromEntries(Object.entries(await rows()).map(([id, row]) => [id, `${row.view}${row.focused ? '*' : ''}`]));
  const onEvent = vi.fn();
  const mode = () => onEvent.mock.calls.filter(([event]) => event.type === 'modeChange').at(-1)?.[0].mode;

  beforeEach(async () => {
    await act(async () => root.render(<Wall
      initialPaneIds={['surface:a', 'surface:b']}
      initialDoors={[
        { id: 'surface:door-a', title: 'A' },
        { id: 'surface:slot', title: 'notes', component: 'tool', tabComponent: 'tool',
          params: { surfaceType: 'tool', command: 'dor __view-markdown /repo/notes.md', cwd: '/repo', toolScope: 'builtin', toolName: 'markdown', toolTarget: '/repo/notes.md', toolPreview: true } },
        { id: 'surface:web', title: 'example.com', component: 'browser', tabComponent: 'surface',
          params: { surfaceType: 'browser', renderMode: 'iframe', url: 'https://example.com' } },
      ]}
      initialMode="command"
      onEvent={onEvent}
    />));
    await flush();
  });

  it('minimizes and restores without moving focus or acknowledging, and a repeat is a no-op', async () => {
    const acknowledge = vi.spyOn(fake, 'alertAcknowledge');
    const before = await views();
    expect(before).toMatchObject({ 'surface:a': 'paned*', 'surface:b': 'paned', 'surface:door-a': 'minimized' });
    onEvent.mockClear();
    expect(await set(['surface:b', 'surface:door-a'], { view: 'minimized' })).toEqual({ ok: true, result: { status: 'set', surfaceIds: ['surface:b', 'surface:door-a'] } });
    expect(await views()).toMatchObject({ 'surface:a': 'paned*', 'surface:b': 'minimized', 'surface:door-a': 'minimized' });

    expect(await set(['surface:b', 'surface:door-a', 'surface:a'], { view: 'paned' })).toMatchObject({ ok: true });
    expect(await views()).toMatchObject({ 'surface:a': 'paned*', 'surface:b': 'paned', 'surface:door-a': 'paned' });
    expect(onEvent.mock.calls.filter(([event]) => event.type === 'modeChange' || event.type === 'selectionChange')).toEqual([]);
    expect(acknowledge).not.toHaveBeenCalled();
  });

  it('refuses to minimize the focused Surface, and applies nothing when any Surface or property is refused', async () => {
    expect(await set(['surface:b', 'surface:a'], { view: 'minimized' })).toEqual({ ok: false, error: "surface 'surface:a' is the focused Surface and cannot be minimized" });
    expect(await set(['surface:b', 'surface:nope'], { view: 'minimized' })).toMatchObject({ ok: false, error: expect.stringContaining('surface:nope') });
    expect(await set(['surface:b', 'surface:slot'], { view: 'minimized', todo: true, title: 'x' })).toMatchObject({ ok: false, error: expect.stringContaining('exactly one surface') });
    expect(await set(['surface:b'], { title: '  ' })).toEqual({ ok: false, error: 'Pane names cannot be blank.' });
    expect(await set([], { view: 'minimized' })).toEqual({ ok: false, error: 'invalid set request' });
    expect(await set(['surface:b'], {})).toMatchObject({ ok: false, error: expect.stringContaining('requires --focus or a property') });
    const after = await rows();
    expect(after['surface:b']).toMatchObject({ view: 'paned', todo: false });
    expect(after['surface:a'].view).toBe('paned');
  });

  it('zooms only with --focus, entering the pane, and --view paned unzooms it', async () => {
    const acknowledge = vi.spyOn(fake, 'alertAcknowledge');
    expect(await set(['surface:door-a'], { view: 'zoomed' })).toMatchObject({ ok: false, error: expect.stringContaining('requires --focus') });
    expect(await set(['surface:door-a'], { view: 'zoomed', focus: true })).toEqual({ ok: true, result: { status: 'set', surfaceIds: ['surface:door-a'] } });
    expect(await views()).toMatchObject({ 'surface:a': 'paned', 'surface:door-a': 'zoomed*' });
    expect(mode()).toBe('passthrough');
    expect(await set(['surface:door-a'], { view: 'paned' })).toMatchObject({ ok: true });
    expect(await views()).toMatchObject({ 'surface:door-a': 'paned*' });
    expect(await set(['surface:door-a'], { view: 'minimized', focus: true })).toMatchObject({ ok: false, error: expect.stringContaining('mutually exclusive') });
    expect(acknowledge).not.toHaveBeenCalled();
  });

  it('focuses a Door by reattaching it into passthrough, without acknowledging', async () => {
    const acknowledge = vi.spyOn(fake, 'alertAcknowledge');
    expect(await set(['surface:door-a'], { focus: true })).toEqual({ ok: true, result: { status: 'set', surfaceIds: ['surface:door-a'] } });
    expect(await views()).toMatchObject({ 'surface:a': 'paned', 'surface:door-a': 'paned*' });
    expect(mode()).toBe('passthrough');
    expect(acknowledge).not.toHaveBeenCalled();
  });

  it('renames a terminal as the inline rename does, and refuses a browser Surface', async () => {
    expect(await set(['surface:b'], { title: ' deploy ' })).toEqual({ ok: true, result: { status: 'set', surfaceIds: ['surface:b'] } });
    expect((await rows())['surface:b'].title).toBe('deploy');
    expect(await set(['surface:web'], { title: 'x' })).toEqual({ ok: false, error: "surface 'surface:web' has no title to set (kind: browser)" });
  });

  it('sets the TODO, dismisses a ring, and pins the preview slot, each a no-op when already so', async () => {
    // A live Session's TODO verbs reach the host.
    registry.set('surface:b', { terminal: { focus() {}, blur() {} } } as unknown as TerminalEntry);
    const verbs = [vi.spyOn(fake, 'alertToggleTodo'), vi.spyOn(fake, 'alertClearTodo'), vi.spyOn(fake, 'alertDismiss')];
    const [toggle, clear, dismiss] = verbs;
    try {
      expect((await rows())['surface:slot'].preview).toBe(true);
      expect(await set(['surface:a', 'surface:slot'], { preview: false, todo: false, ringing: false })).toMatchObject({ ok: true });
      expect((await rows())['surface:slot'].preview).toBeUndefined();
      for (const verb of verbs) expect(verb).not.toHaveBeenCalled();

      await act(async () => { setTerminalActivity('surface:b', { status: 'ALERT_RINGING', episode: createAlertEpisode() }); });
      expect(await set(['surface:b'], { ringing: false })).toEqual({ ok: true, result: { status: 'set', surfaceIds: ['surface:b'] } });
      expect(dismiss).toHaveBeenCalledWith('surface:b');

      // Clearing the TODO clears the ring too, so a ring and its TODO go in one verb.
      dismiss.mockClear();
      expect(await set(['surface:b'], { ringing: false, todo: false })).toMatchObject({ ok: true });
      expect(clear).toHaveBeenCalledWith('surface:b');
      expect(dismiss).not.toHaveBeenCalled();

      await act(async () => { setTerminalActivity('surface:b', {}); });
      expect(await set(['surface:b'], { todo: true })).toMatchObject({ ok: true });
      expect(toggle).toHaveBeenCalledOnce();
      await act(async () => { setTerminalActivity('surface:b', { todo: true }); });
      expect(await set(['surface:b'], { todo: true })).toMatchObject({ ok: true });
      expect(toggle).toHaveBeenCalledOnce();
    } finally { registry.delete('surface:b'); }
  });
});
