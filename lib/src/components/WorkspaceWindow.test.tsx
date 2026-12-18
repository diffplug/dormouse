/**
 * @vitest-environment jsdom
 *
 * The Window composition: one mounted Wall per Workspace, exactly one active,
 * and a switch that costs no Session anything (docs/specs/layout.md →
 * "Workspaces").
 */
import { Profiler, StrictMode, act, useContext } from 'react';
import { flushSync } from 'react-dom';
import { type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SURFACE_CONTROL_METHODS, WINDOW_CONTROL_METHODS } from 'dor/protocol';
import { adoptSurfaceArrival, moveSurface, requestSurfaceMoveToWindow } from './wall/surface-move';
import { MoveWorkspaceAction } from './wall/MoveWorkspaceAction';
import { setOtherWindowWorkspaces } from '../lib/other-window-workspaces';
import { recordToolDirty, resetToolDirty } from '../lib/tool-dirty-store';
import { browserLeafMeta, terminalLeafMeta, toolLeafMeta } from './wall/lath-wall-engine';
import { leafTree } from '../lib/lath/model';
import { SIDEBAR_DEFAULT_WIDTH_PX, SIDEBAR_WIDTH, WorkspaceWindow } from './WorkspaceWindow';
import { sidebarResizing } from './SidebarDivider';
import { TerminalResizeContext } from './wall/wall-context';
import { MOTION_MS, PANE_GUTTER_PX, paneHeader } from './design';
import { WorkspaceMotion } from './WorkspaceMotion';
import { Wall } from './Wall';
import { WorkspaceStrip } from './WorkspaceStrip';
import { mockStripLayout } from './workspace-strip-test-utils';
import * as workspaceStore from '../lib/workspace-store';
import * as workspaceMotion from './workspace-motion';
import * as uiGeometry from '../lib/ui-geometry';
import { LATH_MOTION_MS } from '../lib/lath/animator';
import { closeWorkspaceWithSurfaces, requestWorkspaceClose } from './wall/workspace-lifecycle';
import * as workspaceLifecycle from './wall/workspace-lifecycle';
import * as terminalRegistry from '../lib/terminal-registry';
import * as auxTerminal from '../lib/aux-terminal';
import { setPlatform } from '../lib/platform';
import { FakePtyAdapter } from '../lib/platform/fake-adapter';
import { getActivitySnapshot, setTerminalActivity } from '../lib/terminal-registry';
import { createAlertEpisode } from '../lib/alert-episode';
import { getWallHandle, listWallHandles, resetWallHandles } from './wall/wall-handles';
import * as wallHandles from './wall/wall-handles';
import { resetWorkspaceBootPlans, setWorkspaceBootPlan } from './wall/workspace-boot-plans';
import { mountWallHarness, type WallHarness } from './wall/wall-test-utils';
import { getWorkspaceSurfacesSnapshot, resetWorkspaceSurfaces } from '../lib/workspace-surfaces';
import { isWorkspaceTransferPending, previousWorkspaceSession, publishWorkspaceSession, resetWindowSessionAggregator, seedWindowSession, setWorkspaceTransferPending } from '../lib/window-session-aggregator';
import { getWorkspaceUiSnapshot, requestConfirmation, resetWorkspaceUi, settleConfirmation } from '../lib/workspace-ui-store';
import { resetTodoSpotlight } from '../lib/todo-spotlight';
import { _reopenRecordsForTesting, _resetReopenStackForTesting } from '../lib/reopen-stack';
import { reopenClosed } from './wall/reopen';
import type { WallEvent } from './wall/wall-types';
import { _resetPendingKillsForTesting, finalizePendingKill, finalizePendingKills, getPendingKills, pendingKillKey, restorePendingKill } from '../lib/pending-kills';
import { _resetLabsSettingsForTesting, setDelayedKillSetting } from '../lib/labs-settings';
import {
  closeWorkspace,
  createWorkspace,
  getActiveWorkspaceId,
  getWorkspacesSnapshot,
  resetWorkspaces,
  setActiveWorkspace,
} from '../lib/workspace-store';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** Each mocked terminal's fit gate, as its Wall's Lath host provides it. */
const resizeContexts = vi.hoisted(() => new Map<string, { canFit(id: string): boolean; subscribe(listener: () => void): () => void }>());

vi.mock('./TerminalPane', () => ({
  TerminalPane: ({ id, isFocused }: { id: string; isFocused?: boolean }) => {
    const resize = useContext(TerminalResizeContext);
    if (resize) resizeContexts.set(id, resize);
    return <div data-testid="terminal-pane" data-session-id={id} data-focused={isFocused ? 'true' : 'false'} />;
  },
}));

let harness: WallHarness;
let container: HTMLDivElement;
let root: Root;
let fake: FakePtyAdapter;

beforeEach(() => {
  resetWallHandles();
  resetWorkspaces();
  resetWorkspaceSurfaces();
  resetWorkspaceUi();
  resetWindowSessionAggregator();
  resetWorkspaceBootPlans();
  resetTodoSpotlight();
  _resetReopenStackForTesting();
  fake = new FakePtyAdapter();
  setPlatform(fake);
  harness = mountWallHarness();
  ({ container, root } = harness);
});

afterEach(() => {
  resetToolDirty();
  harness.dispose();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

const flush = (): Promise<void> => harness.flush();
/** Focus, then the task after, when the keyboard watch looks. */
async function focusThenLook(target: HTMLElement): Promise<void> {
  act(() => target.focus());
  await flush();
}
const flushFrame = (): Promise<void> => harness.flushFrame();

/** A window keydown, as the user types it, then a settle. */
async function press(key: string): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
  await flush();
}

function walls(): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[data-workspace-wall]')];
}

function wallFor(workspaceId: string): HTMLElement {
  return container.querySelector<HTMLElement>(`[data-workspace-wall="${workspaceId}"]`)!;
}

/** Every mounted kill confirmation, whichever Wall rendered it. Modals render
 *  into `document.body`, outside every Wall. */
function killConfirms(): HTMLElement[] {
  return [...document.body.querySelectorAll<HTMLElement>('#kill-confirm-title')];
}

function leafIdsIn(workspaceId: string): string[] {
  return [...wallFor(workspaceId).querySelectorAll<HTMLElement>('[data-lath-leaf]')]
    .map((leaf) => leaf.getAttribute('data-lath-leaf')!);
}

async function render(node = <WorkspaceWindow initialPaneIds={['surface:a']} />): Promise<void> {
  await act(async () => root.render(node));
  await flush();
}

describe('WorkspaceWindow', () => {
  it('clicking + enters the new terminal in passthrough and moves keyboard focus off the button', async () => {
    const first = getActiveWorkspaceId();
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    const focus = vi.spyOn(terminalRegistry, 'focusSession');
    const button = container.querySelector<HTMLButtonElement>('[data-workspace-new]')!;
    button.focus();
    await act(async () => { button.click(); });
    await flush();
    await flushFrame();
    const created = getActiveWorkspaceId();
    expect(created).not.toBe(first);
    const [pane] = leafIdsIn(created);
    expect(wallFor(created).querySelector(`[data-session-id="${pane}"][data-focused="true"]`)).not.toBeNull();
    expect(focus).toHaveBeenCalledWith(pane, true);
  });

  it('keeps the outgoing Wall inert and visible beneath the incoming Wall until its fade ends', async () => {
    const first = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', activate: false });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    vi.spyOn(uiGeometry, 'motionIsInstant').mockReturnValue(false);
    for (const wall of walls()) {
      wall.getBoundingClientRect = () => ({ left: 0, top: 40, width: 1000, height: 600 }) as DOMRect;
    }
    for (const tab of container.querySelectorAll<HTMLElement>('[data-workspace-tab]')) {
      tab.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 24 }) as DOMRect;
    }
    await act(async () => { setActiveWorkspace('workspace:2'); });
    expect(wallFor(first).hasAttribute('inert')).toBe(true);
    expect(wallFor(first).classList.contains('invisible')).toBe(false);
    expect(wallFor('workspace:2').hasAttribute('inert')).toBe(false);
    expect(wallFor('workspace:2').classList.contains('z-10')).toBe(true);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, LATH_MOTION_MS + 30)); });
    expect(wallFor(first).classList.contains('invisible')).toBe(true);
    expect(wallFor('workspace:2').classList.contains('invisible')).toBe(false);
  });

  it.each(['x', 'k'])('reveals and confirms a requested workspace close, then selects the next tab (%s)', async (killKey) => {
    // Every Workspace holds a touched shell, so every close confirms.
    vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    vi.spyOn(terminalRegistry, 'getTerminalInstance').mockReturnValue({} as ReturnType<typeof terminalRegistry.getTerminalInstance>);
    const first = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', activate: false });
    createWorkspace({ id: 'workspace:3', activate: false });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    const close = async () => {
      await press(killKey);
    };
    await press('ArrowUp');
    await press('ArrowRight');
    expect(getActiveWorkspaceId()).toBe(first);
    await press(killKey);
    expect(getActiveWorkspaceId()).toBe('workspace:2');
    expect(getWorkspaceUiSnapshot().confirmation?.id).toBe('workspace:2');
    expect(leafIdsIn('workspace:2')).toHaveLength(1);
    await press('Escape');
    expect(getWorkspacesSnapshot().workspaces).toHaveLength(3);
    await close();
    await press(getWorkspaceUiSnapshot().confirmation!.char);
    await flush();
    expect(getActiveWorkspaceId()).toBe('workspace:3');
    expect(getWorkspacesSnapshot().workspaces.map(workspace => workspace.id)).toEqual([first, 'workspace:3']);
    await close();
    expect(getWorkspaceUiSnapshot().confirmation?.id).toBe('workspace:3');
    await press(getWorkspaceUiSnapshot().confirmation!.char);
    await flush();
    expect(getActiveWorkspaceId()).toBe(first);
    await close();
    expect(getWorkspaceUiSnapshot().confirmation?.id).toBe(first);
    await press(getWorkspaceUiSnapshot().confirmation!.char);
    const replacement = getActiveWorkspaceId();
    expect(replacement).not.toBe(first);
    expect(getWorkspacesSnapshot().workspaces).toHaveLength(1);
    expect(leafIdsIn(replacement)).toHaveLength(1);
    expect(getWallHandle(first)).toBeNull();
    expect(leafIdsIn(replacement)).not.toContain('surface:a');
    await close();
    expect(getWorkspaceUiSnapshot().confirmation?.id).toBe(replacement);
  });

  it('returns from the successor tab to pane navigation after a Workspace close', async () => {
    const first = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', activate: false });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    await act(async () => { await closeWorkspaceWithSurfaces(first); });
    await flush();
    expect(getActiveWorkspaceId()).toBe('workspace:2');
    for (const key of ['ArrowDown', 'Enter']) {
      await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
      await flush();
    }
    expect(wallFor('workspace:2').querySelector('[data-focused="true"]')).not.toBeNull();
  });

  it('keeps the closing tab and its Surfaces until the workspace collapse finishes', async () => {
    createWorkspace({ id: 'workspace:2' });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    let finish!: () => void;
    vi.spyOn(workspaceMotion, 'collapseWorkspace').mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    let closing!: Promise<string | null>;
    await act(async () => { closing = closeWorkspaceWithSurfaces('workspace:2'); });
    expect(container.querySelector('[data-workspace-tab="workspace:2"]')).not.toBeNull();
    expect(getWallHandle('workspace:2')!.surfaceIds()).toEqual(['surface:a']);
    await act(async () => { finish(); expect(await closing).toBeNull(); });
    await flush();
    expect(container.querySelector('[data-workspace-tab="workspace:2"]')).toBeNull();
    expect(getWallHandle('workspace:2')).toBeNull();
  });

  it('clicking an inactive tab activates it in command mode even if it was left in passthrough', async () => {
    const first = getActiveWorkspaceId();
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    await act(async () => { getWallHandle(first)!.enterSelectedPane(); });
    await flush();
    expect(wallFor(first).querySelector('[data-focused="true"]')).not.toBeNull();
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    await flush();

    await act(async () => {
      container.querySelector<HTMLButtonElement>(`[data-workspace-tab="${first}"] button`)!.click();
    });
    await flush();
    expect(getActiveWorkspaceId()).toBe(first);
    expect(wallFor(first).querySelector('[data-focused="true"]')).toBeNull();
    expect(container.querySelector('[data-workspace-rename-for]')).toBeNull();
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '|', bubbles: true })); });
    await flush();
    expect(leafIdsIn(first)).toHaveLength(2);
  });

  it.each(['command', 'passthrough'] as const)('clicking the active tab renames without leaving %s mode', async mode => {
    const first = getActiveWorkspaceId();
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    if (mode === 'passthrough') {
      await act(async () => { getWallHandle(first)!.enterSelectedPane(); });
      await flush();
    }
    const focused = () => wallFor(first).querySelector('[data-focused="true"]') !== null;
    expect(focused()).toBe(mode === 'passthrough');
    await act(async () => {
      container.querySelector<HTMLButtonElement>(`[data-workspace-tab="${first}"] button`)!.click();
    });
    const input = container.querySelector<HTMLInputElement>('[data-workspace-rename-for]')!;
    expect(document.activeElement).toBe(input);
    expect(focused()).toBe(mode === 'passthrough');
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await flush();
    expect(container.querySelector('[data-workspace-rename-for]')).toBeNull();
    expect(focused()).toBe(mode === 'passthrough');
  });

  it.each(['submit', 'cancel'] as const)('hands keyboard focus back to the passthrough terminal when a rename ends on %s', async ending => {
    const first = getActiveWorkspaceId();
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    await act(async () => { getWallHandle(first)!.enterSelectedPane(); });
    await flush();
    await flushFrame();
    await act(async () => {
      container.querySelector<HTMLButtonElement>(`[data-workspace-tab="${first}"] button`)!.click();
    });
    const input = container.querySelector<HTMLInputElement>('[data-workspace-rename-for]')!;
    expect(document.activeElement).toBe(input);
    const focus = vi.spyOn(terminalRegistry, 'focusSession');
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: ending === 'submit' ? 'Enter' : 'Escape', bubbles: true }));
    });
    await flush();
    await flushFrame();
    expect(container.querySelector('[data-workspace-rename-for]')).toBeNull();
    expect(focus).toHaveBeenCalledWith('surface:a', true);
  });

  it('hands keyboard focus back to the passthrough terminal after a tab menu row', async () => {
    const first = getActiveWorkspaceId();
    workspaceStore.renameWorkspace(first, 'Build');
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    await act(async () => { getWallHandle(first)!.enterSelectedPane(); });
    await flush();
    await flushFrame();
    await act(async () => {
      container.querySelector(`[data-workspace-tab="${first}"]`)!
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
    });
    const focus = vi.spyOn(terminalRegistry, 'focusSession');
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-workspace-menu-item="auto-name"]')!.click(); });
    await flush();
    await flushFrame();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(focus).toHaveBeenCalledWith('surface:a', true);
  });

  it('leaves keyboard focus alone when a command-mode rename ends', async () => {
    const first = getActiveWorkspaceId();
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    await act(async () => {
      container.querySelector<HTMLButtonElement>(`[data-workspace-tab="${first}"] button`)!.click();
    });
    const input = container.querySelector<HTMLInputElement>('[data-workspace-rename-for]')!;
    const focus = vi.spyOn(terminalRegistry, 'focusSession');
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await flush();
    await flushFrame();
    expect(focus).not.toHaveBeenCalled();
  });

  it('comma edits the highlighted Workspace without switching, then returns to navigation', async () => {
    const first = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', name: 'Build', activate: false });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    const press = async (key: string, target: EventTarget = window) => {
      await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
      await flush();
    };
    await press('ArrowUp');
    await press('ArrowRight');
    await press(',');
    const input = container.querySelector<HTMLInputElement>('[data-workspace-rename-for="workspace:2"]')!;
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('Build');
    expect(getActiveWorkspaceId()).toBe(first);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Deploy');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press('Enter', input);
    expect(getWorkspacesSnapshot().workspaces.find(workspace => workspace.id === 'workspace:2')?.name).toBe('Deploy');
    expect(container.querySelector('[data-workspace-rename-for]')).toBeNull();
    expect(getActiveWorkspaceId()).toBe(first);
    await press('Enter');
    expect(getActiveWorkspaceId()).toBe('workspace:2');
  });

  it('keeps removed Workspace commands inert on a selected tab', async () => {
    const first = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', activate: false });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    await act(async () => { getWallHandle(first)!.selectWorkspaceTab(); });
    for (const key of ['n', 'p', '$', '&']) {
      await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
      await flush();
      expect(getActiveWorkspaceId()).toBe(first);
      expect(getWorkspacesSnapshot().workspaces).toHaveLength(2);
      expect(getWorkspaceUiSnapshot().renamingId).toBeNull();
      expect(getWorkspaceUiSnapshot().confirmation).toBeNull();
      expect(wallFor(first).querySelector('[data-focused="true"]')).toBeNull();
      // An unbound key raises the stray-key prompt, which holds the next keys.
      expect(document.querySelector('[data-stray-key-prompt]')).not.toBeNull();
      await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
      await flush();
    }
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true, cancelable: true })); });
    await flush();
    expect(getActiveWorkspaceId()).toBe('workspace:2');
  });

  it('navigates Workspace tabs with arrows and Enter, entering the active tab or creating from +', async () => {
    const first = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', activate: false });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    const press = async (key: string, code = '') => {
      await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true })); });
      await flush();
    };
    await press('ArrowUp');
    await press('ArrowRight');
    expect(getActiveWorkspaceId()).toBe(first);
    await press('Enter');
    expect(getActiveWorkspaceId()).toBe('workspace:2');
    expect(wallFor('workspace:2').querySelector('[data-focused="true"]')).toBeNull();
    await press('Enter');
    expect(wallFor('workspace:2').querySelector('[data-focused="true"]')).not.toBeNull();
    expect(container.querySelector('[data-workspace-rename-for]')).toBeNull();

    await press('Alt', 'AltLeft');
    await press('Alt', 'AltRight');
    await press('ArrowUp');
    await press('ArrowLeft');
    await press('ArrowDown');
    expect(getActiveWorkspaceId()).toBe('workspace:2');
    await press('Enter');
    expect(wallFor('workspace:2').querySelector('[data-focused="true"]')).not.toBeNull();

    await press('Alt', 'AltLeft');
    await press('Alt', 'AltRight');
    await press('ArrowUp');
    await press('ArrowRight'); // +
    await press('Enter');
    const created = getActiveWorkspaceId();
    expect(getWorkspacesSnapshot().workspaces).toHaveLength(3);
    expect(created).not.toBe('workspace:2');
    expect(wallFor(created).querySelector('[data-focused="true"]')).not.toBeNull();
  });

  it.each(['active', 'inactive'])('a digit leaves the %s Workspace in command mode with its tab selected', async target => {
    const first = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', activate: false });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    const [key, id] = target === 'active' ? ['1', first] : ['2', 'workspace:2'];
    await press(key);
    expect(getActiveWorkspaceId()).toBe(id);
    expect(wallFor(id).querySelector('[data-focused="true"]')).toBeNull();
    expect(container.querySelector('[data-workspace-rename-for]')).toBeNull();
    // Comma renames only a selected tab.
    await press(',');
    expect(getWorkspaceUiSnapshot().renamingId).toBe(id);
  });

  /** docs/specs/layout.md -> "Workspace tabs": the pill is a click on the TODO
   *  member, so keys go there next — from the Workspace the click left too. */
  it('enters a Workspace\'s TODO pane from its tab pill in passthrough, keyboard focus included, hidden or visible', async () => {
    const first = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', activate: false });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPlans={{
      [first]: { initialPaneIds: ['surface:a'] },
      'workspace:2': { initialPaneIds: ['pane-x', 'pane-y'] },
    }} /></>);
    // Left in passthrough, so the switch hands keyboard focus over.
    await act(async () => { getWallHandle(first)!.enterSelectedPane(); });
    await flush();
    await act(async () => { setTerminalActivity('pane-y', { todo: true }); });
    // Stand-ins for the panes' xterms, focusable as a browser allows: never
    // inside an inert (hidden) Workspace.
    const releases: Array<() => void> = [];
    const keysFor = (id: string) => {
      const keys = document.createElement('textarea');
      wallFor('workspace:2').append(keys);
      releases.push(terminalRegistry.registerSurfaceFocusHandle(id, {
        focus: () => { if (!keys.closest('[inert]')) keys.focus(); },
        blur: () => keys.blur(),
      }), () => keys.remove());
      return keys;
    };
    const keysY = keysFor('pane-y');
    const keysX = keysFor('pane-x');
    const acknowledge = vi.spyOn(fake, 'alertAcknowledge');
    const clearing = [vi.spyOn(fake, 'alertDismiss'), vi.spyOn(fake, 'alertClearTodo'), vi.spyOn(fake, 'alertToggleTodo')];
    const clickPill = async () => {
      const pill = container.querySelector<HTMLButtonElement>('[data-workspace-tab="workspace:2"] [data-workspace-tab-todo]')!;
      // Chromium focuses a pressed button; the click must not leave it there.
      pill.focus();
      await act(async () => { pill.click(); });
      await flush();
      await flushFrame();
    };
    try {
      await clickPill();
      expect(getActiveWorkspaceId()).toBe('workspace:2');
      expect(wallFor('workspace:2').querySelector('[data-session-id="pane-y"][data-focused="true"]')).not.toBeNull();
      expect(document.activeElement).toBe(keysY);
      // As a click on the pane: acknowledged without input, so a ring would
      // leave its TODO, and no verb clears the TODO it has.
      expect(acknowledge.mock.calls).toEqual([['pane-y']]);
      for (const verb of clearing) expect(verb).not.toHaveBeenCalled();
      expect(getActivitySnapshot().get('pane-y')?.todo).toBe(true);

      // The visible tab's pill moves the keys on to the next TODO the same way.
      await act(async () => { setTerminalActivity('pane-x', { todo: true }); });
      await clickPill();
      expect(wallFor('workspace:2').querySelector('[data-session-id="pane-x"][data-focused="true"]')).not.toBeNull();
      expect(document.activeElement).toBe(keysX);
      expect(acknowledge.mock.calls).toEqual([['pane-y'], ['pane-x']]);
    } finally {
      for (const release of releases) release();
      terminalRegistry.clearTerminalActivity();
    }
  });

  /** Where a tab pill's click lands, that
   *  Surface's header pill says so — a Door's once the click reattached it. */
  it('spotlights the header pill a tab TODO pill enters, reattaching a Door, replaying a repeat, never clearing a TODO', async () => {
    const first = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', activate: false });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPlans={{
      [first]: { initialPaneIds: ['surface:a'] },
      'workspace:2': { initialPaneIds: ['pane-x', 'pane-y'], initialDoors: [{ id: 'surface:door-z', title: 'Z' }] },
    }} /></>);
    await act(async () => { setTerminalActivity('pane-y', { todo: true }); });
    const acknowledge = vi.spyOn(fake, 'alertAcknowledge');
    const clearing = [
      vi.spyOn(fake, 'alertDismiss'), vi.spyOn(fake, 'alertClearTodo'), vi.spyOn(fake, 'alertToggleTodo'),
      vi.spyOn(terminalRegistry, 'dismissSessionAlert'), vi.spyOn(terminalRegistry, 'clearSessionTodo'),
      vi.spyOn(terminalRegistry, 'toggleSessionTodo'),
    ];
    const pill = () => container.querySelector<HTMLButtonElement>('[data-workspace-tab="workspace:2"] [data-workspace-tab-todo]')!;
    const spotlightOn = (id: string) => wallFor('workspace:2').querySelector(`[data-session-todo-for="${id}"] [data-todo-spotlight]`);
    const inPassthrough = (id: string) => wallFor('workspace:2').querySelector(`[data-session-id="${id}"][data-focused="true"]`) !== null;
    const clickPill = async () => {
      await act(async () => { pill().click(); });
      await flush();
    };
    try {
      // The hover asks the hidden Workspace's Wall where the click will land.
      await act(async () => { pill().dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body })); });
      expect(pill().title).toMatch(/^Next TODO: \S/);
      expect(spotlightOn('pane-y')).toBeNull();

      await clickPill();
      expect(getActiveWorkspaceId()).toBe('workspace:2');
      expect(inPassthrough('pane-y')).toBe(true);
      const landed = spotlightOn('pane-y');
      expect(landed).not.toBeNull();
      // Its only TODO again, from passthrough on it: the same pill, replayed.
      await clickPill();
      expect(inPassthrough('pane-y')).toBe(true);
      expect(spotlightOn('pane-y')).not.toBeNull();
      expect(spotlightOn('pane-y')).not.toBe(landed);

      // Next after pane-y, the Door: reattached into passthrough, where its
      // header's pill takes the pulse; pane-y's ends.
      await act(async () => { setTerminalActivity('surface:door-z', { todo: true }); });
      await clickPill();
      expect(wallFor('workspace:2').querySelector('[data-door-id="surface:door-z"]')).toBeNull();
      expect(inPassthrough('surface:door-z')).toBe(true);
      expect(spotlightOn('surface:door-z')).not.toBeNull();
      expect(spotlightOn('pane-y')).toBeNull();

      expect(acknowledge.mock.calls).toEqual([['pane-y'], ['pane-y'], ['surface:door-z']]);
      for (const verb of clearing) expect(verb).not.toHaveBeenCalled();
      expect(['pane-y', 'surface:door-z'].map((id) => getActivitySnapshot().get(id)?.todo)).toEqual([true, true]);
    } finally {
      terminalRegistry.clearTerminalActivity();
    }
  });

  it('answers a key from one Wall even when that key activates another', async () => {
    // A browser runs a microtask checkpoint between listeners, which is where
    // React commits the newly active Wall. Synchronous dispatch skips it, so each
    // keydown listener commits pending renders before the next one runs.
    const committing = new WeakMap<EventListenerOrEventListenerObject, EventListener>();
    const add = window.addEventListener.bind(window);
    const remove = window.removeEventListener.bind(window);
    vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      if (type !== 'keydown' || typeof listener !== 'function') return add(type, listener, options);
      const commit: EventListener = (e) => { listener(e); flushSync(() => {}); };
      committing.set(listener, commit);
      return add(type, commit, options);
    }) as typeof window.addEventListener);
    vi.spyOn(window, 'removeEventListener').mockImplementation(((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) =>
      remove(type, committing.get(listener) ?? listener, options)) as typeof window.removeEventListener);

    createWorkspace({ id: 'workspace:2', activate: false });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    const activate = vi.spyOn(workspaceLifecycle, 'activateWorkspaceTab');
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true, cancelable: true })); });
    await flush();
    // The newly activated Wall must not dispatch the same key a second time.
    expect(activate).toHaveBeenCalledOnce();
    expect(getActiveWorkspaceId()).toBe('workspace:2');
  });

  it('returns to a live pane when the highlighted Workspace disappears', async () => {
    const first = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', activate: false });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    for (const key of ['ArrowUp', 'ArrowRight']) {
      await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
    }
    await act(async () => { closeWorkspace('workspace:2'); });
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await flush();
    expect(getActiveWorkspaceId()).toBe(first);
    expect(wallFor(first).querySelector('[data-session-id="surface:a"][data-focused="true"]')).not.toBeNull();
  });

  it('hands a highlighted tab that goes into the dropdown to "N more…", which Enter opens', async () => {
    createWorkspace({ id: 'workspace:2', activate: false });
    createWorkspace({ id: 'workspace:3', activate: false });
    let room = 600;
    mockStripLayout(() => room);
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    for (const key of ['ArrowUp', 'ArrowRight']) {
      await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
    }
    room = 200;
    // Any render of the strip measures again, as its resize observer would.
    await act(async () => { workspaceStore.renameWorkspace('workspace:3', 'Three'); });
    expect(getWorkspaceUiSnapshot().overflowIds).toEqual(['workspace:2', 'workspace:3']);
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(getWorkspaceUiSnapshot().overflowMenu).toBe(true);
  });

  it('mounts one Wall per Workspace with exactly one active, and seeds only the boot Workspace', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await render();
    expect(leafIdsIn(first)).toEqual(['surface:a']);

    const second = await act(async () => createWorkspace({ id: 'workspace:2' }).id);
    // The harness's reduced motion keeps the switch's crossfade: wait it out.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, MOTION_MS.fast + 30)); });

    expect(walls().map((wall) => wall.dataset.workspaceShown)).toEqual(['false', 'true']);
    expect(getActiveWorkspaceId()).toBe(second);
    // A Workspace created later gets no boot record: Lath's fresh branch spawns
    // exactly one pane, and the boot Workspace is untouched.
    expect(leafIdsIn(first)).toEqual(['surface:a']);
    expect(leafIdsIn(second)).toHaveLength(1);
    expect(leafIdsIn(second)[0]).not.toBe('surface:a');
    // Both Walls are in the same grid cell, so the box never changes on a switch.
    expect(walls().every((wall) => wall.style.gridColumn === '1' && wall.className.includes('row-start-1'))).toBe(true);
    expect(wallFor(first).className).toContain('invisible');
    expect(wallFor(first).hasAttribute('inert')).toBe(true);
    expect(wallFor(second).className).not.toContain('invisible');
    expect(wallFor(second).hasAttribute('inert')).toBe(false);
  });

  it('mounts a returning Workspace from the record it brought, not the one it first booted with', async () => {
    // A Workspace can leave this Window and come back — dragged out and dragged
    // in again (docs/specs/standalone.md → "Transfer"). Its first mount latched
    // a plan; re-using that one would put a fresh default pane over the Sessions
    // that just arrived, and the running work would be gone.
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await render();

    const moving = await act(async () => createWorkspace({ id: 'workspace:travelling' }).id);
    await flush();
    const bootPane = leafIdsIn(moving)[0]!;

    // It leaves.
    await act(async () => { closeWorkspace(moving); });
    await flush();
    expect(walls().map((wall) => wall.dataset.workspaceWall)).toEqual([first]);

    // …and comes back, carrying its own record.
    setWorkspaceBootPlan(moving, { initialPaneIds: ['pane-arrived'] });
    await act(async () => { createWorkspace({ id: moving }); });
    await flush();

    expect(leafIdsIn(moving)).toEqual(['pane-arrived']);
    expect(leafIdsIn(moving)).not.toContain(bootPane);
  });

  it('registers one handle per Workspace, publishing membership, even under StrictMode', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await render(<StrictMode><WorkspaceWindow initialPaneIds={['surface:a']} /></StrictMode>);
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    await flush();

    expect(listWallHandles().map((handle) => handle.workspaceId).sort()).toEqual([first, 'workspace:2'].sort());
    expect(getWallHandle(first)!.surfaceIds()).toEqual(['surface:a']);
    expect(getWorkspaceSurfacesSnapshot().get(first)).toEqual(['surface:a']);
    expect(getWorkspaceSurfacesSnapshot().get('workspace:2')).toHaveLength(1);
  });

  it('costs a Session nothing to switch: the leaf is never remounted and no ring replays', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await render();
    setTerminalActivity('surface:a', { status: 'ALERT_RINGING', episode: createAlertEpisode() });
    const episodeBefore = getActivitySnapshot().get('surface:a')!.episode;
    expect(episodeBefore?.id).toBeTruthy();
    const leafBefore = wallFor(first).querySelector('[data-lath-leaf="surface:a"]');
    const paneBefore = wallFor(first).querySelector('[data-session-id="surface:a"]');

    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    await flush();
    await act(async () => { setActiveWorkspace(first); });
    await flush();

    // A switch flips a prop; it never unmounts a leaf, so nothing calls
    // mountElement / resumeTerminal / restoreTerminal and the delivery episode
    // cannot restart (docs/specs/glossary.md → "Invariants" I8).
    expect(wallFor(first).querySelector('[data-lath-leaf="surface:a"]')).toBe(leafBefore);
    expect(wallFor(first).querySelector('[data-session-id="surface:a"]')).toBe(paneBefore);
    expect(getActivitySnapshot().get('surface:a')!.episode?.id).toBe(episodeBefore?.id);
  });

  it('gives host New Terminal and the dialog hosts to the visible Workspace only', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await render(
      <WorkspaceWindow initialPaneIds={['surface:a']} dialogHost={<div data-testid="dialog-host" />} />,
    );
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    await flush();

    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:new-terminal', { detail: {} }));
    });
    await flush();

    expect(leafIdsIn(first)).toEqual(['surface:a']);
    expect(leafIdsIn('workspace:2')).toHaveLength(2);
    // One dialog host for the Window, rendered by the visible Workspace's Wall
    // so it sits in that Wall's DialogKeyboardContext.
    const hosts = container.querySelectorAll('[data-testid="dialog-host"]');
    expect(hosts).toHaveLength(1);
    expect(wallFor('workspace:2').contains(hosts[0])).toBe(true);
  });

  it('closeAll empties a Workspace without the auto-spawn refilling it', async () => {
    await render();
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    await flush();

    const handle = getWallHandle('workspace:2')!;
    expect(handle.surfaceIds()).toHaveLength(1);
    await act(async () => { expect(await handle.closeAll()).toBeNull(); });
    await flush();
    expect(handle.surfaceIds()).toEqual([]);
    expect(leafIdsIn('workspace:2')).toEqual([]);
  });

  it('keeps a dead PTY\'s retained cwd and alert across a restored Workspace\'s first save', async () => {
    // The first save after a restore has nothing of its own to compare against:
    // it must read the record boot seeded, or a pane whose PTY did not survive
    // the relaunch (its probe answers null) loses the cwd and alert the last
    // run persisted for it — exactly the values a cold restore spawns it from.
    const first = getWorkspacesSnapshot().workspaces[0].id;
    seedWindowSession({
      version: 2,
      workspaces: [{
        id: first,
        name: 'One',
        nameIsAuto: false,
        session: {
          version: 4,
          doors: [],
          panes: [{ id: 'surface:a', title: 'Pane A', cwd: '/retained', untouched: false, alert: { status: 'IDLE', todo: true } }],
        },
      }],
      activeWorkspaceId: first,
    });
    await render();

    await act(async () => { await getWallHandle(first)!.flushPersistence(); });

    const saved = previousWorkspaceSession(first)!.panes.find((pane) => pane.id === 'surface:a');
    expect(saved).toMatchObject({ cwd: '/retained', alert: { status: 'IDLE', todo: true } });
  });

  it('leaves no persisted record behind a closed Workspace', async () => {
    // The closing Wall's unmount used to publish one last time, putting the
    // Workspace it had just forgotten back into the next Window blob — with its
    // Surfaces gone — for the next launch to restore as an empty Workspace.
    await render();
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    await flush();
    // Its Wall has saved at least once, as one does the moment it auto-spawns.
    publishWorkspaceSession('workspace:2', { version: 4, panes: [] });
    expect(previousWorkspaceSession('workspace:2')).not.toBeNull();

    await act(async () => { await closeWorkspaceWithSurfaces('workspace:2'); });
    await flush();

    expect(getWorkspacesSnapshot().workspaces.map((ws) => ws.id)).not.toContain('workspace:2');
    expect(previousWorkspaceSession('workspace:2')).toBeNull();
  });

  it('serializes two closes started together, so the survivor keeps its Surfaces', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await render();
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    await flush();

    // Both close verbs run: the second is refused rather than emptying a Wall
    // the store will then refuse to remove.
    let refusals: Array<string | null> = [];
    await act(async () => {
      refusals = await Promise.all([
        closeWorkspaceWithSurfaces(first),
        closeWorkspaceWithSurfaces('workspace:2'),
      ]);
    });
    await flush();

    expect(refusals.filter((refusal) => refusal === null)).toHaveLength(1);
    const survivors = getWorkspacesSnapshot().workspaces;
    expect(survivors).toHaveLength(1);
    expect(getWallHandle(survivors[0].id)!.surfaceIds()).toHaveLength(1);
    expect(leafIdsIn(survivors[0].id)).toHaveLength(1);
  });

  it.each([
    SURFACE_CONTROL_METHODS.split,
    SURFACE_CONTROL_METHODS.tool,
    SURFACE_CONTROL_METHODS.browser,
  ])('refuses %s while its Workspace is closing', async (method) => {
    await render();
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    await flush();
    const handle = getWallHandle('workspace:2')!;
    const [paneId] = handle.surfaceIds();
    const respond = vi.fn();

    await act(async () => {
      // Dispatched INSIDE the walk: `dor split` from a member pane still routes
      // here, and a Surface born behind the walk would ride the unmount out.
      const closing = handle.closeAll();
      handle.handleDorControl({
        requestId: 'r1',
        method,
        surfaceId: paneId,
        // `session` names the browser the two browser verbs would bind.
        params: { direction: 'right', session: 'gui-closing' },
        respond,
      });
      expect(await closing).toBeNull();
    });
    await flush();

    expect(respond).toHaveBeenCalledWith({ ok: false, error: 'this workspace is closing' });
    expect(handle.surfaceIds()).toEqual([]);
    expect(leafIdsIn('workspace:2')).toEqual([]);
  });

  it('refuses a Playwright surface.browser whose host answer lands after the close began', async () => {
    // The Playwright arm asks the host for the viewer before it creates
    // anything, so the guard above is not the last word.
    const status = Promise.withResolvers<{ ok: boolean; stream: number; headed: boolean }>();
    const browser = vi.fn(() => status.promise);
    Object.assign(fake, { browserProviders: ['agent-browser', 'playwright'], browser });
    await render();
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    await flush();
    const handle = getWallHandle('workspace:2')!;
    const [paneId] = handle.surfaceIds();
    const respond = vi.fn();

    act(() => {
      void handle.handleDorControl({
        requestId: 'late-pw',
        method: SURFACE_CONTROL_METHODS.browser,
        surfaceId: paneId,
        params: { provider: 'playwright', session: 'late', cwd: '/repo' },
        respond,
      });
    });
    await flush();
    expect(browser).toHaveBeenCalledWith(expect.objectContaining({ provider: 'playwright', op: 'attach', binding: expect.objectContaining({ session: 'late' }) }));
    await act(async () => { expect(await handle.closeAll()).toBeNull(); });
    await act(async () => status.resolve({ ok: true, stream: 4321, headed: false }));
    await flush();

    expect(respond).toHaveBeenCalledWith({ ok: false, error: 'this workspace is closing' });
    expect(handle.surfaceIds()).toEqual([]);
  });

  // One browser, one Surface, across the window (docs/specs/dor-browser.md →
  // "Managed identity"): a raw `--session` names no key to steer it.
  it('answers a surface.browser for a session another Workspace shows with that Surface, creating none', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    const browser = vi.fn(async () => ({ ok: true, stream: 4321, headed: false }));
    Object.assign(fake, { browserProviders: ['agent-browser', 'playwright'], browser });
    await render();
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    await flush();
    const bind = async (workspaceId: string, extra: Record<string, unknown> = {}) => {
      const handle = getWallHandle(workspaceId)!;
      const respond = vi.fn();
      await act(async () => {
        await handle.handleDorControl({
          requestId: `bind-${workspaceId}`,
          method: SURFACE_CONTROL_METHODS.browser,
          surfaceId: handle.surfaceIds()[0],
          params: { provider: 'playwright', session: 'shared', cwd: '/repo', ...extra },
          respond,
        });
      });
      await flush();
      return respond.mock.calls[0]?.[0] as { ok: boolean; result: { status: string; surfaceId: string } };
    };

    const created = await bind('workspace:2');
    expect(created.ok).toBe(true);
    expect(created.result.status).toBe('created');
    expect(getWallHandle('workspace:2')!.surfaceIds()).toContain(created.result.surfaceId);
    const before = getWallHandle(first)!.surfaceIds().length;

    const again = await bind(first);
    expect(again.ok).toBe(true);
    expect(again.result.status).toBe('existing');
    expect(again.result.surfaceId).toBe(created.result.surfaceId);
    expect(getWallHandle(first)!.surfaceIds()).toHaveLength(before);

    // A `--from` here routes the request here; the holder answers it without placing anything.
    const placed = await bind(first, { from: getWallHandle(first)!.surfaceIds()[0] });
    expect(placed).toMatchObject({ ok: true, result: { status: 'existing', surfaceId: created.result.surfaceId } });
    expect(getWallHandle(first)!.surfaceIds()).toHaveLength(before);
  });

  it('names each Workspace its own agent-browser session for the same --key', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await render();
    await act(async () => { createWorkspace({ id: 'workspace:2', name: 'build' }); });
    await flush();

    /** `dor agent-browser --key default` asking whichever Workspace will hold the browser
     *  what that key's session is called. */
    const sessionFor = (workspaceId: string): string => {
      const respond = vi.fn();
      getWallHandle(workspaceId)!.handleDorControl({
        requestId: 'r1',
        method: SURFACE_CONTROL_METHODS.resolveBrowser,
        params: { provider: 'agent-browser', key: 'default' },
        respond,
      });
      expect(respond).toHaveBeenCalledWith({ ok: true, result: { binding: { session: expect.any(String) }, fresh: false } });
      return respond.mock.calls[0][0].result.binding.session;
    };

    // One `--key default` per Workspace, not one shared browser: the session
    // name carries the Workspace's id, its colon scrubbed: a session name is a
    // socket path.
    expect(first).toBe('workspace:1');
    expect(sessionFor(first)).toBe('dormouse_workspace-1_default');
    expect(sessionFor('workspace:2')).toBe('dormouse_workspace-2_default');
  });

  it('keeps a hidden Workspace out of the window keyboard: its kill confirm outlives an Escape next door', async () => {
    vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await render();
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    await flush();


    // Stage the confirmation in ws-2 while it is the visible Workspace.
    await press('x');
    expect(killConfirms()).toHaveLength(1);

    // Hidden: the overlay is unmounted, so its Escape trap hears nothing…
    await act(async () => { setActiveWorkspace(first); });
    await flush();
    expect(killConfirms()).toHaveLength(0);
    await press('Escape');

    // …and the staged confirmation is still there on the way back.
    await act(async () => { setActiveWorkspace('workspace:2'); });
    await flush();
    expect(killConfirms()).toHaveLength(1);
  });

  it('binds the command-mode Workspace keys through the active Wall only', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await render();

    // A bare `c` never creates a Workspace; that is the strip's `+`. It, like
    // every unbound key, raises the stray-key prompt that Escape takes down.
    const stray = async (key: string) => {
      await press(key);
      expect(document.querySelector('[data-stray-key-prompt]')).not.toBeNull();
      await press('Escape');
    };
    await stray('c');
    const ids = () => getWorkspacesSnapshot().workspaces.map((workspace) => workspace.id);
    expect(ids()).toHaveLength(1);
    await act(async () => { createWorkspace(); });
    await flush();
    const second = ids()[1];
    expect(getActiveWorkspaceId()).toBe(second);

    for (const key of ['n', 'p', '$', '&']) await stray(key);
    expect(getActiveWorkspaceId()).toBe(second);
    await press('1');
    expect(getActiveWorkspaceId()).toBe(first);
    // Out of range does nothing rather than wrapping.
    await press('9');
    expect(getActiveWorkspaceId()).toBe(first);

    await press('2');
    expect(getActiveWorkspaceId()).toBe(second);
  });

  it('closes a fresh Workspace without confirming', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await render();
    const handle = getWallHandle(first)!;
    expect(handle.needsCloseConfirmation()).toBe(false);
  });
});


it.each([
  ['switched', true],
  ['transferring', false],
  ['closed', false],
] as const)('respects Workspace lifecycle after takeover acceptance: %s', async (change, launches) => {
  const controller = new AbortController();
  const typed: string[] = [];
  const first = getActiveWorkspaceId();
  try {
    await render();
    act(() => fake.spawnPty('surface:a'));
    fake.setInputHandler('surface:a', data => typed.push(data));
    terminalRegistry.seedTerminalManualCwd('surface:a', '/repo');
    terminalRegistry.applyTerminalSemanticEvents('surface:a', [
      { type: 'commandLine', commandLine: 'dor tool -- pnpm dev' },
      { type: 'commandStart', source: 'osc633_boundaries' },
    ]);
    const respond = vi.fn();
    await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
      method: SURFACE_CONTROL_METHODS.tool, surfaceId: 'surface:a',
      params: { command: ['pnpm', 'dev'], cwd: '/repo' }, signal: controller.signal, respond,
    } })));
    expect(respond).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ status: 'takeover' }) }));
    await act(async () => {
      if (change === 'transferring') setWorkspaceTransferPending(first, true);
      else createWorkspace({ id: 'workspace:2' });
    });
    if (change === 'closed') {
      await act(async () => {
        expect(await closeWorkspaceWithSurfaces(first, 'silent')).toBeNull();
      });
    }
    await act(async () => {
      terminalRegistry.applyTerminalSemanticEvents('surface:a', [{ type: 'promptStart' }]);
    });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
    expect(typed).toEqual(launches ? ['pnpm dev\r'] : []);
    if (change === 'closed') {
      expect(getWallHandle(first)).toBeNull();
      expect(getWorkspacesSnapshot().workspaces.map(workspace => workspace.id)).toEqual(['workspace:2']);
    } else {
      expect(leafIdsIn(first)).toEqual(['surface:a']);
      const prepared = await getWallHandle(first)!.prepareWorkspaceTransfer();
      expect(prepared.payload.workspace.session.panes[0]?.surfaceType === 'tool').toBe(launches);
    }
    if (change !== 'transferring') expect(getActiveWorkspaceId()).toBe('workspace:2');
  } finally {
    controller.abort();
    setWorkspaceTransferPending(first, false);
    fake.clearInputHandler('surface:a');
    act(() => terminalRegistry.removeTerminalPaneState('surface:a'));
  }
});

it('takes over a caller in a sidebar shown beside the main Workspace, which holds the keyboard', async () => {
  const controller = new AbortController();
  const first = getActiveWorkspaceId();
  try {
    createWorkspace({ id: 'workspace:2', activate: false });
    await render();
    // The keyboard is in the main area, not in the caller's Workspace.
    await act(async () => {
      workspaceStore.pinSidebar(first);
      workspaceStore.setActiveWorkspace('workspace:2');
    });
    await flush();
    act(() => fake.spawnPty('surface:a'));
    terminalRegistry.seedTerminalManualCwd('surface:a', '/repo');
    terminalRegistry.applyTerminalSemanticEvents('surface:a', [
      { type: 'commandLine', commandLine: 'dor tool -- pnpm dev' },
      { type: 'commandStart', source: 'osc633_boundaries' },
    ]);
    const respond = vi.fn();
    await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
      method: SURFACE_CONTROL_METHODS.tool, surfaceId: 'surface:a',
      params: { command: ['pnpm', 'dev'], cwd: '/repo' }, signal: controller.signal, respond,
    } })));
    expect(respond).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ status: 'takeover' }) }));
  } finally {
    controller.abort();
    act(() => terminalRegistry.removeTerminalPaneState('surface:a'));
  }
});

it('routes Tools to the requested Workspace and never launches after lookup races closure', async () => {
  const lookup = { status: 'untrusted' as const, projectRoot: '/repo', path: '/repo/dormouse.yml', name: 'storybook', run: 'pnpm storybook', upstreamUrl: null, warnings: [] };
  const gate = Promise.withResolvers<typeof lookup>();
  const toolControl = vi.fn().mockResolvedValueOnce(lookup).mockImplementationOnce(() => gate.promise);
  Object.assign(fake, { toolControl });
  await render();
  const first = getActiveWorkspaceId();
  await act(async () => { createWorkspace({ id: 'workspace:2' }); });
  await flush();
  const respond = vi.fn();
  await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
    requestId: 'tool-route', surfaceId: 'surface:a', method: SURFACE_CONTROL_METHODS.tool,
    params: { workspace: 'workspace:2', name: 'storybook', cwd: '/repo' }, respond,
  } })));
  await flush();
  expect(respond).toHaveBeenCalledWith(expect.objectContaining({ ok: true, result: expect.objectContaining({ status: 'pending' }) }));
  expect(leafIdsIn(first)).toEqual(['surface:a']);
  expect(leafIdsIn('workspace:2')).toHaveLength(2);
  expect(getActiveWorkspaceId()).toBe('workspace:2');

  const handle = getWallHandle('workspace:2')!;
  const late = vi.fn();
  act(() => { void handle.handleDorControl({ requestId: 'late-tool', method: SURFACE_CONTROL_METHODS.tool,
    params: { name: 'storybook', cwd: '/repo' }, respond: late }); });
  await flush();
  await act(async () => { await handle.closeAll(); });
  await act(async () => gate.resolve(lookup));
  await flush();
  expect(late).toHaveBeenCalledWith({ ok: false, error: 'this workspace is closing' });
  expect(handle.surfaceIds()).toEqual([]);
});


it('lists every Workspace with ids unique across them, and no second spelling', async () => {
  createWorkspace({ id: 'workspace:2', activate: false });
  await render(<WorkspaceWindow />);
  let listed: { ok: boolean; result?: { surfaces: Array<{ id: string }> } } | undefined;
  await act(async () => { listed = await new Promise(resolve => {
    window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
      requestId: 'all', method: SURFACE_CONTROL_METHODS.list, params: { scope: 'all' }, respond: resolve,
    } }));
  }); });
  const rows = listed!.result!.surfaces;
  expect(rows).toHaveLength(2);
  expect(new Set(rows.map(row => row.id)).size).toBe(2);
  for (const row of rows) expect(row).not.toHaveProperty('ref');
});

// Composed directly, so each case states the pair outright.
describe('a Wall shown but not active', () => {
  async function renderShown(active: boolean): Promise<string> {
    const id = getActiveWorkspaceId();
    await render(
      <WorkspaceMotion id={id} shown place={{ gridColumn: '1' }}>
        <Wall workspaceId={id} shown active={active} initialPaneIds={['surface:a']} dialogHost={<div data-testid="dialog-host" />} />
      </WorkspaceMotion>,
    );
    return id;
  }

  it('takes pointer input', async () => {
    const id = await renderShown(false);
    expect(wallFor(id).hasAttribute('inert')).toBe(false);
    expect(wallFor(id).className).not.toContain('pointer-events-none');
    expect(wallFor(id).className).not.toContain('invisible');
  });

  it('answers no window key', async () => {
    const id = await renderShown(false);
    await press('|');
    expect(leafIdsIn(id)).toEqual(['surface:a']);
  });

  it('presents as a Wall in an unfocused window', async () => {
    const header = (id: string) => wallFor(id).querySelector<HTMLElement>('[data-pane-header-for="surface:a"]')!;
    const id = getActiveWorkspaceId();
    const renderPassthrough = (active: boolean) => render(
      <WorkspaceMotion id={id} shown place={{ gridColumn: '1' }}>
        <Wall workspaceId={id} shown active={active} initialMode="passthrough" initialPaneIds={['surface:a']} />
      </WorkspaceMotion>,
    );
    await renderPassthrough(true);
    expect(header(id).className).toBe(paneHeader({ state: 'active' }));
    await renderPassthrough(false);
    expect(header(id).className).toBe(paneHeader({ state: 'inactive' }));
  });

  it('renders no modal host or kill confirmation, keeping the one it staged while active', async () => {
    vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    const dialogHost = () => container.querySelector('[data-testid="dialog-host"]');
    await renderShown(true);
    await press('x');
    expect(killConfirms()).toHaveLength(1);
    expect(dialogHost()).not.toBeNull();
    await renderShown(false);
    expect(killConfirms()).toHaveLength(0);
    expect(dialogHost()).toBeNull();
    await renderShown(true);
    expect(killConfirms()).toHaveLength(1);
  });
});

describe('a sidebar beside the main Workspace', () => {
  const content = () => container.querySelector<HTMLElement>('[data-workspace-content]')!;
  const column = (id: string) => wallFor(id).style.gridColumn;
  const shown = () => walls().filter(wall => wall.dataset.workspaceShown === 'true').map(wall => wall.dataset.workspaceWall);
  // The sidebar's width less a pane gutter, then main.
  const sidebarTracks = `calc(${SIDEBAR_WIDTH} - 7px) minmax(0, 1fr)`;
  const divider = () => container.querySelector<HTMLElement>('[data-sidebar-divider]');

  /** Three Workspaces, the first in the main area, and their Walls mounted. */
  async function three(): Promise<[string, string, string]> {
    const first = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', activate: false });
    createWorkspace({ id: 'workspace:3', activate: false });
    await render(<WorkspaceWindow initialPaneIds={['surface:a']} />);
    return [first, 'workspace:2', 'workspace:3'];
  }

  it('never moves or remounts a Wall across pin, collapse, expand, unpin, and a width change', async () => {
    const [first, second, third] = await three();
    const before = walls();
    const nodes = () => [...content().querySelectorAll(':scope > [data-workspace-wall]')];
    const order = nodes();
    const placed = new Map(before.map(wall => [wall.dataset.workspaceWall!, wall]));
    const unchanged = () => {
      expect(nodes()).toEqual(order);
      for (const [id, wall] of placed) expect(wallFor(id)).toBe(wall);
    };

    await act(async () => { workspaceStore.pinSidebar(third); });
    await flush();
    unchanged();
    expect(content().style.gridTemplateColumns).toBe(sidebarTracks);
    // Main's box starts one pane gutter inside the sidebar's, so their panes
    // sit a split's gutter apart.
    expect([column(third), column(first), column(second)]).toEqual(['1 / -1', '2', '2']);
    expect(wallFor(third).style.width).toBe(SIDEBAR_WIDTH);
    // Main's slide uncovers the sidebar, so it enters where it stands.
    expect([third, first].map((id) => wallFor(id).dataset.workspaceInPlace)).toEqual(['true', undefined]);
    expect(shown().sort()).toEqual([first, third].sort());
    expect(divider()).not.toBeNull();

    await act(async () => { workspaceStore.setSidebarCollapsed(true); });
    await flush();
    unchanged();
    // Collapsed, it keeps its width while its column closes.
    expect(content().style.gridTemplateColumns).toBe('0px minmax(0px, 1fr)');
    expect(wallFor(third).style.width).toBe(SIDEBAR_WIDTH);
    expect([column(third), column(first), column(second)]).toEqual(['1 / -1', '2', '2']);
    expect(shown()).toEqual([first]);
    expect(divider()).toBeNull();

    await act(async () => { workspaceStore.setSidebarCollapsed(false); });
    await flush();
    unchanged();
    expect(content().style.gridTemplateColumns).toBe(sidebarTracks);

    await act(async () => { workspaceStore.setSidebarWidth(480); });
    await flush();
    unchanged();
    expect(content().style.getPropertyValue('--sidebar-px')).toBe('480px');

    await act(async () => { workspaceStore.unpinSidebar(); });
    await flush();
    unchanged();
    expect(content().style.gridTemplateColumns).not.toContain(SIDEBAR_WIDTH);
    expect([column(third), column(first), column(second)]).toEqual(['1', '1', '1']);
  });

  it('shows the stored width, the default where none is stored, clamped by CSS alone', async () => {
    const [, , third] = await three();
    await act(async () => { workspaceStore.pinSidebar(third); });
    await flush();
    expect(content().style.getPropertyValue('--sidebar-px')).toBe(`${SIDEBAR_DEFAULT_WIDTH_PX}px`);
    expect(SIDEBAR_DEFAULT_WIDTH_PX).toBe(360);
    // At least 200px, never more than half the content area, which wins.
    expect(SIDEBAR_WIDTH).toBe('min(max(200px, var(--sidebar-drag-px, var(--sidebar-px))), 50%)');
    await act(async () => { workspaceStore.setSidebarWidth(250); });
    await flush();
    expect(content().style.getPropertyValue('--sidebar-px')).toBe('250px');
  });

  it('slides collapse and expand, and snaps under reduced motion', async () => {
    const instant = vi.spyOn(uiGeometry, 'motionIsInstant').mockReturnValue(false);
    const [, , third] = await three();
    await act(async () => { workspaceStore.pinSidebar(third); });
    await flush();
    expect(content().style.transition).toBe(`grid-template-columns ${LATH_MOTION_MS}ms var(--motion-ease-out)`);
    instant.mockReturnValue(true);
    await act(async () => { workspaceStore.setSidebarCollapsed(true); });
    await flush();
    expect(content().style.transition).toBe('');
  });

  describe('its divider', () => {
    /** The sidebar's column as CSS lays it out: the drag's width, else the
     *  stored, at least 200px and at most 600px, half a 1200px window, less
     *  the gutter. */
    function stubShownWidth(): void {
      const real = window.getComputedStyle.bind(window);
      vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
        const style = real(element, pseudo);
        if (element !== content()) return style;
        const raw = content().style.getPropertyValue('--sidebar-drag-px') || content().style.getPropertyValue('--sidebar-px');
        const collapsed = content().style.gridTemplateColumns.startsWith('0px');
        const columns = collapsed ? '0px 1200px' : `${Math.min(Math.max(200, parseFloat(raw)), 600) - PANE_GUTTER_PX}px 600px`;
        return new Proxy(style, { get: (target, key) => (key === 'gridTemplateColumns' ? columns : Reflect.get(target, key)) });
      });
    }
    const pointer = (type: string, clientX: number, target: EventTarget = window) => act(async () => {
      target.dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true, button: 0, clientX }));
    });

    const commits = vi.fn();

    async function pinned(): Promise<void> {
      vi.spyOn(uiGeometry, 'motionIsInstant').mockReturnValue(false);
      createWorkspace({ id: 'workspace:2', activate: false });
      createWorkspace({ id: 'workspace:3', activate: false });
      await render(<Profiler id="window" onRender={commits}><WorkspaceWindow initialPaneIds={['surface:a']} /></Profiler>);
      await act(async () => { workspaceStore.pinSidebar('workspace:3'); });
      await flush();
      stubShownWidth();
    }

    it('follows the pointer through a CSS variable and stores the shown width only at release', async () => {
      await pinned();
      await pointer('pointerdown', 400, divider()!);
      commits.mockClear();
      await pointer('pointermove', 460);
      expect(content().style.getPropertyValue('--sidebar-drag-px')).toBe('420px');
      expect(content().style.transition).toBe('none');
      expect(sidebarResizing()).toBe(true);
      // Past half the window: CSS clamps what shows, and the release stores that.
      await pointer('pointermove', 900);
      expect(content().style.getPropertyValue('--sidebar-drag-px')).toBe('860px');
      expect(getWorkspacesSnapshot().sidebar?.width).toBeUndefined();
      // Nothing in the Window rendered mid-drag.
      expect(commits).not.toHaveBeenCalled();
      await pointer('pointerup', 900);
      await flush();
      expect(getWorkspacesSnapshot().sidebar?.width).toBe(600);
      expect(content().style.getPropertyValue('--sidebar-drag-px')).toBe('');
      expect(content().style.getPropertyValue('--sidebar-px')).toBe('600px');
      expect(content().style.transition).toBe(`grid-template-columns ${LATH_MOTION_MS}ms var(--motion-ease-out)`);
      expect(sidebarResizing()).toBe(false);
    });

    it('stores no narrower than the minimum', async () => {
      await pinned();
      await pointer('pointerdown', 400, divider()!);
      await pointer('pointerup', 0);
      expect(getWorkspacesSnapshot().sidebar?.width).toBe(200);
    });

    it('reverts on Escape, storing nothing, and shields iframes meanwhile', async () => {
      await pinned();
      const shielded = () => document.documentElement.hasAttribute('data-frame-shield');
      await pointer('pointerdown', 400, divider()!);
      expect(shielded()).toBe(true);
      await pointer('pointermove', 300);
      await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      expect(shielded()).toBe(false);
      expect(content().style.getPropertyValue('--sidebar-drag-px')).toBe('');
      await pointer('pointerup', 300);
      expect(getWorkspacesSnapshot().sidebar?.width).toBeUndefined();
    });

    it.each([
      ['collapses', () => workspaceStore.setSidebarCollapsed(true), `grid-template-columns ${LATH_MOTION_MS}ms var(--motion-ease-out)`],
      ['is unpinned', () => workspaceStore.unpinSidebar(), ''],
      // A replaced store pins another Workspace, at the width it stored.
      ['is replaced', () => workspaceStore.setWorkspaces({ ...workspaceStore.getWorkspacesSnapshot(), sidebar: { id: 'workspace:2', collapsed: false, width: 300 } }), `grid-template-columns ${LATH_MOTION_MS}ms var(--motion-ease-out)`],
    ])('ends a drag uncommitted when the sidebar %s under it', async (_, change, transition) => {
      await pinned();
      await act(async () => { workspaceStore.setSidebarWidth(300); });
      const resize = resizeContexts.get('surface:a')!;
      const woken = vi.fn();
      const unsubscribe = resize.subscribe(woken);
      await pointer('pointerdown', 400, divider()!);
      await pointer('pointermove', 460);
      await act(async () => { change(); });
      await flush();
      expect(document.documentElement.hasAttribute('data-frame-shield')).toBe(false);
      expect(sidebarResizing()).toBe(false);
      expect(resize.canFit('surface:a')).toBe(true);
      expect(woken).toHaveBeenCalled();
      expect(content().style.getPropertyValue('--sidebar-drag-px')).toBe('');
      expect(content().style.transition).toBe(transition);
      // The pointer no longer drives anything, and its release stores nothing.
      await pointer('pointermove', 520);
      expect(content().style.getPropertyValue('--sidebar-drag-px')).toBe('');
      await pointer('pointerup', 520);
      expect(getWorkspacesSnapshot().sidebar?.width ?? 300).toBe(300);
      unsubscribe();
    });

    it('ignores a secondary-button press', async () => {
      await pinned();
      await act(async () => { divider()!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 2, clientX: 400 })); });
      await pointer('pointermove', 460);
      expect(content().style.getPropertyValue('--sidebar-drag-px')).toBe('');
      expect(sidebarResizing()).toBe(false);
    });

    it('holds off terminal fits while the slide runs, waking them as it ends or is reversed', async () => {
      await pinned();
      const resize = resizeContexts.get('surface:a')!;
      const woken = vi.fn();
      const unsubscribe = resize.subscribe(woken);
      const transition = (type: string, target: EventTarget = content()) => act(async () => {
        target.dispatchEvent(new Event(type, { bubbles: true }));
      });
      await transition('transitionrun');
      expect(resize.canFit('surface:a')).toBe(false);
      // A transition inside the Window is not the slide.
      await transition('transitionend', wallFor('workspace:3'));
      expect(resize.canFit('surface:a')).toBe(false);
      await transition('transitioncancel');
      expect(resize.canFit('surface:a')).toBe(true);
      expect(woken).toHaveBeenCalledTimes(1);
      await transition('transitionrun');
      await transition('transitionend');
      expect(resize.canFit('surface:a')).toBe(true);
      expect(woken).toHaveBeenCalledTimes(2);
      // A slide whose end never arrives settles by its deadline.
      vi.useFakeTimers();
      await transition('transitionrun');
      expect(resize.canFit('surface:a')).toBe(false);
      await act(async () => { vi.advanceTimersByTime(2 * LATH_MOTION_MS); });
      vi.useRealTimers();
      expect(resize.canFit('surface:a')).toBe(true);
      expect(woken).toHaveBeenCalledTimes(3);
      unsubscribe();
    });

    it('holds off terminal fits until the release, then wakes them', async () => {
      await pinned();
      const resize = resizeContexts.get('surface:a')!;
      const woken = vi.fn();
      const unsubscribe = resize.subscribe(woken);
      expect(resize.canFit('surface:a')).toBe(true);
      await pointer('pointerdown', 400, divider()!);
      await pointer('pointermove', 460);
      expect(resize.canFit('surface:a')).toBe(false);
      expect(woken).not.toHaveBeenCalled();
      await pointer('pointerup', 460);
      expect(resize.canFit('surface:a')).toBe(true);
      expect(woken).toHaveBeenCalled();
      unsubscribe();
    });
  });

  it('1 expands a collapsed sidebar, gives it the keyboard, and selects its tab', async () => {
    const first = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', activate: false });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    await act(async () => { workspaceStore.pinSidebar('workspace:2'); workspaceStore.setSidebarCollapsed(true); });
    await flush();
    expect(getActiveWorkspaceId()).toBe(first);
    await press('1');
    expect(getWorkspacesSnapshot().sidebar).toEqual({ id: 'workspace:2', collapsed: false });
    expect(getActiveWorkspaceId()).toBe('workspace:2');
    expect(shown().sort()).toEqual([first, 'workspace:2'].sort());
    // Comma renames only a selected tab.
    await press(',');
    expect(getWorkspaceUiSnapshot().renamingId).toBe('workspace:2');
  });

  it('pinning the main Workspace keeps its keyboard and shows its neighbor beside it', async () => {
    const [first, second] = await three();
    await act(async () => { workspaceStore.pinSidebar(first); });
    await flush();
    expect(shown().sort()).toEqual([first, second].sort());
    // Keys reach the sidebar alone.
    await press('|');
    expect(leafIdsIn(first)).toHaveLength(2);
    expect(leafIdsIn(second)).toHaveLength(1);
  });

  it('a press in the shown Wall without the keyboard hands it over', async () => {
    const [first, , third] = await three();
    await act(async () => { workspaceStore.pinSidebar(third); });
    await flush();
    expect(getActiveWorkspaceId()).toBe(first);
    await act(async () => { wallFor(third).dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
    expect(getActiveWorkspaceId()).toBe(third);
    await act(async () => { wallFor(first).dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
    expect(getActiveWorkspaceId()).toBe(first);
  });

  it('focus landing in the shown Wall without the keyboard hands it over; in a hidden one it does not', async () => {
    const [first, second, third] = await three();
    await act(async () => { workspaceStore.pinSidebar(third); });
    await flush();
    const focusable = (id: string) => {
      const target = document.createElement('button');
      wallFor(id).appendChild(target);
      return target;
    };
    await focusThenLook(focusable(third));
    expect(getActiveWorkspaceId()).toBe(third);
    const hidden = focusable(second);
    await focusThenLook(hidden);
    expect(getActiveWorkspaceId()).toBe(third);
    expect(document.activeElement).not.toBe(hidden);
    await focusThenLook(focusable(first));
    expect(getActiveWorkspaceId()).toBe(first);
  });

  it('takes focus back from a page parked in the shown Wall without the keyboard, which stays where it was', async () => {
    const [first, , third] = await three();
    await act(async () => { workspaceStore.pinSidebar(third); });
    await flush();
    expect(getActiveWorkspaceId()).toBe(first);
    // A Doored page in the sidebar, kept mounted out of sight, focusing itself.
    const leaf = wallFor(third).appendChild(document.createElement('div'));
    leaf.dataset.lathLeaf = 'surface:doored';
    leaf.dataset.lathParked = '';
    const page = leaf.appendChild(document.createElement('button'));
    vi.spyOn(getWallHandle(third)!, 'parksSurface').mockImplementation(id => id === 'surface:doored');
    await focusThenLook(page);
    expect(getActiveWorkspaceId()).toBe(first);
    expect(document.activeElement).not.toBe(page);
  });

  it('shows Doors only on the sidebar\'s Baseboard, and the host notice on the main one wherever the keyboard is', async () => {
    const first = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', activate: false });
    await render(<WorkspaceWindow initialPaneIds={['surface:a']} baseboardNotice={<span data-testid="notice" />} />);
    await act(async () => { workspaceStore.pinSidebar('workspace:2'); workspaceStore.setActiveWorkspace('workspace:2'); });
    await flush();
    const settings = (id: string) => wallFor(id).querySelector('[data-open-settings]');
    expect(settings('workspace:2')).toBeNull();
    expect(settings(first)).not.toBeNull();
    expect(wallFor(first).querySelector('[data-testid="notice"]')).not.toBeNull();
    expect(wallFor('workspace:2').querySelector('[data-testid="notice"]')).toBeNull();
  });

  it('shows the command-mode hint once, on the leftmost shown Wall\'s Baseboard', async () => {
    // Every Baseboard 1000px wide, with no width to its right cluster.
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: HTMLElement) {
        if (target.classList.contains('h-7')) this.callback([{ target, contentRect: { width: 1000 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      unobserve() {}
      disconnect() {}
    });
    try {
      const first = getActiveWorkspaceId();
      createWorkspace({ id: 'workspace:2', activate: false });
      await render(<WorkspaceWindow initialPaneIds={['surface:a']} />);
      const hinted = () => walls().filter(wall => wall.textContent!.includes('to enter command mode')).map(wall => wall.dataset.workspaceWall);
      expect(hinted()).toEqual([first]);
      // Expanded, the sidebar is leftmost, wherever the keyboard is.
      await act(async () => { workspaceStore.pinSidebar('workspace:2'); workspaceStore.setActiveWorkspace(first); });
      await flush();
      expect(hinted()).toEqual(['workspace:2']);
      await act(async () => { workspaceStore.setSidebarCollapsed(true); });
      await flush();
      expect(hinted()).toEqual([first]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('arrows between the sidebar and main', () => {
  // Sidebar `workspace:2`: s1 over s2, the top third and the rest. Main: a
  // two-by-two grid, m1 m2 over m3 m4. Each column's box sits a gutter apart.
  const SIDEBAR = 'workspace:2';
  const col = (a: string, b: string, top = 0.5) => ({ kind: 'split', dir: 'col', children: [
    { node: { kind: 'leaf', id: a }, weight: top }, { node: { kind: 'leaf', id: b }, weight: 1 - top }] });
  const plan = (root: object, ids: string[], doors: string[]) => ({
    restoredLathLayout: { version: 1, tree: { root }, leafMeta: Object.fromEntries(ids.map(id => [id, terminalLeafMeta(id)])) },
    initialDoors: doors.map(id => ({ id, title: id })),
  });
  let main: string;
  /** Each Wall's selection, told apart by its ids' first letter. */
  let selected: Record<string, string | null>;
  let modes: string[];

  async function columns({ sidebarDoors = ['sd1', 'sd2'] }: { sidebarDoors?: string[] } = {}): Promise<void> {
    main = getActiveWorkspaceId();
    createWorkspace({ id: SIDEBAR, activate: false });
    workspaceStore.pinSidebar(SIDEBAR);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const inSidebar = this.closest('[data-workspace-wall]')?.getAttribute('data-workspace-wall') === SIDEBAR;
      const [left, width] = inSidebar ? [0, 300] : [307, 800];
      return { x: left, y: 40, left, top: 40, width, height: 600, right: left + width, bottom: 640, toJSON() {} } as DOMRect;
    });
    selected = {};
    modes = [];
    const onEvent = (event: WallEvent) => {
      if (event.type === 'selectionChange' && event.id) selected[event.id.startsWith('s') ? SIDEBAR : main] = event.id;
      if (event.type === 'modeChange') modes.push(event.mode);
    };
    await render(<WorkspaceWindow onEvent={onEvent} initialPlans={{
      [main]: plan({ kind: 'split', dir: 'row', children: [
        { node: col('m1', 'm3'), weight: 0.5 }, { node: col('m2', 'm4'), weight: 0.5 }] }, ['m1', 'm2', 'm3', 'm4'], ['md1', 'md2']),
      [SIDEBAR]: plan(col('s1', 's2', 0.3), ['s1', 's2'], sidebarDoors),
    }} />);
    expect(getActiveWorkspaceId()).toBe(main);
  }

  /** Where the keyboard is: its Wall and that Wall's selection. */
  const at = () => [getActiveWorkspaceId(), selected[getActiveWorkspaceId()]];
  const zoomed = (id: string) => container.querySelector<HTMLElement>(`[data-lath-leaf="${id}"]`)!.style.zIndex === '40';

  it('crosses at either edge to the spatially adjacent pane, the keyboard following in command mode', async () => {
    await columns();
    await press('ArrowDown');
    expect(at()).toEqual([main, 'm3']);
    // m3 sits beside s2 alone.
    await press('ArrowLeft');
    expect(at()).toEqual([SIDEBAR, 's2']);
    // Back returns to the origin, where geometry alone would pick m1.
    await press('ArrowRight');
    expect(at()).toEqual([main, 'm3']);
    await press('ArrowLeft');
    await press('ArrowUp');
    expect(at()).toEqual([SIDEBAR, 's1']);
    await press('ArrowDown');
    // From s2 with no breadcrumb into main: the nearest overlapping pane, top
    // first on a tie, not the m3 main last had selected.
    await press('ArrowRight');
    expect(at()).toEqual([main, 'm1']);
    // In-Wall arrows still win short of the edge.
    await press('ArrowRight');
    expect(at()).toEqual([main, 'm2']);
  });

  it('forgets the crossing when the selected pane becomes a Door and comes back', async () => {
    await columns();
    await press('ArrowDown');
    await press('ArrowLeft');
    expect(at()).toEqual([SIDEBAR, 's2']);
    await press('m');
    await press('m');
    expect(at()).toEqual([SIDEBAR, 's2']);
    await press('ArrowRight');
    expect(at()).toEqual([main, 'm1']);
  });

  it('lands in command mode in a column left in passthrough', async () => {
    await columns();
    await act(async () => { setActiveWorkspace(SIDEBAR); });
    await press('Enter');
    expect(modes.at(-1)).toBe('passthrough');
    await act(async () => { setActiveWorkspace(main); });
    await press('ArrowLeft');
    expect(modes.at(-1)).toBe('command');
    expect(at()).toEqual([SIDEBAR, 's1']);
    await press('ArrowDown');
    expect(at()).toEqual([SIDEBAR, 's2']);
  });

  it('crosses along the Baseboards between main\'s first Door and the sidebar\'s last', async () => {
    await columns();
    await press('ArrowDown');
    await press('ArrowDown');
    expect(at()).toEqual([main, 'md1']);
    await press('ArrowLeft');
    expect(at()).toEqual([SIDEBAR, 'sd2']);
    await press('ArrowLeft');
    expect(at()).toEqual([SIDEBAR, 'sd1']);
    await press('ArrowRight');
    await press('ArrowRight');
    expect(at()).toEqual([main, 'md1']);
  });

  it('stops at the edge of a Baseboard whose neighbor has no Doors', async () => {
    await columns({ sidebarDoors: [] });
    await press('ArrowDown');
    await press('ArrowDown');
    await press('ArrowLeft');
    expect(at()).toEqual([main, 'md1']);
  });

  it('never crosses into or expands a collapsed sidebar; a zoomed pane then moves within its Wall', async () => {
    await columns();
    await act(async () => { workspaceStore.setSidebarCollapsed(true); });
    await press('ArrowLeft');
    expect(at()).toEqual([main, 'm1']);
    expect(getWorkspacesSnapshot().sidebar?.collapsed).toBe(true);
    await press('ArrowRight');
    await press('z');
    await act(async () => { getWallHandle(main)!.enterCommandMode(); });
    await press('ArrowLeft');
    expect(at()).toEqual([main, 'm1']);
    expect(zoomed('m2')).toBe(false);
  });

  it('crosses from a zoomed pane, which keeps its zoom, and lands on the other column\'s zoomed pane', async () => {
    await columns();
    await press('ArrowRight');
    await press('z');
    await act(async () => { getWallHandle(main)!.enterCommandMode(); });
    // m2 has m1 to its left, but zoomed it fills main.
    await press('ArrowLeft');
    expect(at()).toEqual([SIDEBAR, 's1']);
    expect(zoomed('m2')).toBe(true);
    await press('ArrowDown');
    await press('z');
    await act(async () => { getWallHandle(SIDEBAR)!.enterCommandMode(); });
    await press('ArrowRight');
    expect(at()).toEqual([main, 'm2']);
    expect(zoomed('m2')).toBe(true);
    // Into the sidebar from m1's row: its zoomed s2, not the adjacent s1.
    await press('ArrowLeft');
    expect(at()).toEqual([SIDEBAR, 's2']);
    expect(zoomed('s2')).toBe(true);
  });

  it('keeps the swap chords inside one Wall', async () => {
    await columns();
    const layout = () => [leafIdsIn(SIDEBAR), leafIdsIn(main)];
    const before = layout();
    const swap = async (key: string) => {
      await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true })); });
      await flush();
    };
    await swap('ArrowLeft');
    expect(at()).toEqual([main, 'm1']);
    await press('ArrowLeft');
    // The breadcrumb names m1, in the other Wall.
    await swap('ArrowRight');
    expect(at()).toEqual([SIDEBAR, 's1']);
    expect(layout()).toEqual(before);
  });
});

describe('Surface moves between Workspaces', () => {
  const request = (destination: { workspace: string } | { new: true }, focus = false) => ({ destination, focus, dangerouslyDestroyIframePageState: false });
  async function twoWalls(sourcePanes = ['surface:a', 'surface:b']) {
    const source = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', name: 'new', activate: false });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPlans={{ [source]: { initialPaneIds: sourcePanes }, 'workspace:2': { initialPaneIds: ['pane-x'] } }} /></>);
    return source;
  }

  it('preserves Session identity, ref, TODO and retained cwd, and recomputes both unions', async () => {
    const source = await twoWalls(['surface:3', 'surface:b']);
    publishWorkspaceSession(source, { version: 4, panes: [{ id: 'surface:3', title: 'exited', cwd: '/retained', untouched: false }, { id: 'surface:b', title: 'other', cwd: null, untouched: false }] });
    await act(async () => setTerminalActivity('surface:3', { todo: true }));
    const kill = vi.spyOn(fake, 'killPty');
    const acknowledge = vi.spyOn(fake, 'alertAcknowledge');
    let result;
    await act(async () => { result = await moveSurface('surface:3', request({ workspace: 'workspace-name:new' })); });
    expect(result).toMatchObject({ surfaceId: 'surface:3', workspaceId: 'workspace:2' });
    expect(getWallHandle(source)!.surfaceIds()).toEqual(['surface:b']);
    expect(getWallHandle('workspace:2')!.surfaceIds()).toEqual(['pane-x', 'surface:3']);
    expect(getActiveWorkspaceId()).toBe(source);
    expect(kill).not.toHaveBeenCalled();
    expect(acknowledge).not.toHaveBeenCalled();
    expect(getActivitySnapshot().get('surface:3')?.todo).toBe(true);
    expect(getWorkspaceSurfacesSnapshot().get(source)).toEqual(['surface:b']);
    expect(getWorkspaceSurfacesSnapshot().get('workspace:2')).toContain('surface:3');
    expect(previousWorkspaceSession('workspace:2')?.panes.find(p => p.id === 'surface:3')?.cwd).toBe('/retained');
    // A ref cached before the move still names the moved Surface, asked from
    // the Workspace it left.
    const respond = vi.fn();
    await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
      requestId: 'cached', surfaceId: 'surface:b', method: SURFACE_CONTROL_METHODS.read, params: { surface: 'surface:3' }, respond,
    } })));
    expect(respond).toHaveBeenCalledWith(expect.objectContaining({ ok: true, result: expect.objectContaining({ surfaceId: 'surface:3' }) }));
  });

  it('fences a save collected during adoption before the retained cwd migrates', async () => {
    const source = await twoWalls();
    publishWorkspaceSession(source, { version: 4, panes: [{ id: 'surface:a', title: 'exited', cwd: '/retained', untouched: false }, { id: 'surface:b', title: 'other', cwd: null, untouched: false }] });
    const target = getWallHandle('workspace:2')!;
    const finish = target.finishSurfaceMove;
    let duringCommit!: Promise<void>;
    vi.spyOn(target, 'finishSurfaceMove').mockImplementation(() => {
      finish();
      duringCommit = target.flushPersistence({ probeCwd: false });
    });
    await act(async () => {
      await moveSurface('surface:a', request({ workspace: 'workspace:2' }));
      await duringCommit;
    });
    expect(previousWorkspaceSession('workspace:2')?.panes.find(pane => pane.id === 'surface:a')?.cwd).toBe('/retained');
  });

  it('routes a moved dor caller to its destination: its cached refs still name their Surfaces, and ensure can duplicate work left behind', async () => {
    const source = await twoWalls(['surface:31', 'surface:32']);
    terminalRegistry.seedTerminalManualCwd('surface:32', '/repo');
    terminalRegistry.applyTerminalSemanticEvents('surface:32', [{ type: 'commandLine', commandLine: 'pnpm dev' }, { type: 'commandStart', source: 'osc633_boundaries' }]);
    await act(async () => { await moveSurface('surface:31', request({ workspace: 'workspace:2' })); });
    const ask = async (method: string, params: Record<string, unknown>) => {
      let answer: unknown;
      await act(async () => { answer = await new Promise(resolve => {
        window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
          requestId: 'moved-caller', surfaceId: 'surface:31', method, params, respond: resolve,
        } }));
        if (method === SURFACE_CONTROL_METHODS.ensure) {
          const created = getWallHandle('workspace:2')!.surfaceIds().find(id => id !== 'pane-x' && id !== 'surface:31')!;
          fake.spawnPty(created);
          terminalRegistry.applyTerminalSemanticEvents(created, [{ type: 'promptStart' }]);
        }
      }); });
      return answer;
    };
    expect(await ask(SURFACE_CONTROL_METHODS.read, { surface: 'surface:32' })).toMatchObject({ ok: true, result: { surfaceId: 'surface:32' } });
    expect(await ask(SURFACE_CONTROL_METHODS.read, { surface: 'surface:31' })).toMatchObject({ ok: true, result: { surfaceId: 'surface:31' } });
    expect(await ask(SURFACE_CONTROL_METHODS.ensure, { command: ['pnpm', 'dev'], cwd: '/repo', minimized: false, restart: false })).toMatchObject({ ok: true, result: { status: 'created' } });
    expect(getWallHandle(source)!.surfaceIds()).toEqual(['surface:32']);
    expect(getWallHandle('workspace:2')!.surfaceIds()).toHaveLength(3);
  });

  it('places a dropped Surface where the drop put it, else beside the last live pane once that placement has gone stale', async () => {
    await twoWalls(['surface:a', 'surface:b', 'surface:c']);
    await act(async () => { await moveSurface('surface:a', { ...request({ workspace: 'workspace:2' }), placement: { kind: 'edge', path: [], edge: 'left' } }); });
    expect(getWallHandle('workspace:2')!.surfaceIds()).toEqual(['surface:a', 'pane-x']);
    // A path no longer in the tree places it as a move without one does.
    await act(async () => { await moveSurface('surface:b', { ...request({ workspace: 'workspace:2' }), placement: { kind: 'edge', path: [7], edge: 'left' } }); });
    expect(getWallHandle('workspace:2')!.surfaceIds()).toHaveLength(3);
    expect(getWallHandle('workspace:2')!.surfaceIds()).toContain('surface:b');
  });

  it('removes an emptied source and activates the destination in command mode for a neutral CLI move', async () => {
    const source = await twoWalls(['surface:a']);
    await act(async () => { await moveSurface('surface:a', request({ workspace: 'workspace:2' })); });
    expect(getWorkspacesSnapshot().workspaces.map(ws => ws.id)).toEqual(['workspace:2']);
    expect(getWallHandle(source)).toBeNull();
    expect(getActiveWorkspaceId()).toBe('workspace:2');
    expect(wallFor('workspace:2').querySelector('[data-focused="true"]')).toBeNull();
  });

  it('creates a receiving Workspace with only the moved Surface and follows a GUI move into passthrough', async () => {
    const source = await twoWalls();
    let result: Awaited<ReturnType<typeof moveSurface>> = null;
    await act(async () => { result = await moveSurface('surface:a', request({ new: true }), true); });
    const target = getActiveWorkspaceId();
    expect(target).not.toBe(source);
    expect(getWallHandle(target)!.surfaceIds()).toEqual(['surface:a']);
    expect(wallFor(target).querySelector('[data-session-id="surface:a"][data-focused="true"]')).not.toBeNull();
    expect(result).toMatchObject({ surfaceId: 'surface:a' });
    await act(async () => { await expect(moveSurface('surface:a', request({ new: true }))).rejects.toThrow('only Surface'); });
  });

  it('selects the moved Surface in a new Workspace a neutral CLI move creates', async () => {
    await twoWalls();
    let moved!: NonNullable<Awaited<ReturnType<typeof moveSurface>>>;
    await act(async () => { moved = (await moveSurface('surface:a', request({ new: true })))!; });
    await act(async () => { setActiveWorkspace(moved.workspaceId); });
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    expect(wallFor(moved.workspaceId).querySelector('[data-session-id="surface:a"][data-focused="true"]')).not.toBeNull();
  });

  it('rolls back layout and ownership when destination adoption fails', async () => {
    const source = await twoWalls();
    const target = getWallHandle('workspace:2')!;
    const adoption = vi.spyOn(target, 'adoptSurfaceMove').mockImplementation(() => { throw new Error('placement failed'); });
    await act(async () => { await expect(moveSurface('surface:a', request({ workspace: 'workspace:2' }))).rejects.toThrow('placement failed'); });
    expect(getWallHandle(source)!.surfaceIds()).toEqual(['surface:a', 'surface:b']);
    expect(target.surfaceIds()).toEqual(['pane-x']);
    adoption.mockRestore();
  });

  it('refuses a move to a new Workspace whose Wall is not registered synchronously, and discards it', async () => {
    const source = await twoWalls();
    const real = wallHandles.getWallHandle;
    vi.spyOn(wallHandles, 'getWallHandle').mockImplementation(id => id === source || id === 'workspace:2' ? real(id) : null);
    await act(async () => { await expect(moveSurface('surface:a', request({ new: true }))).rejects.toThrow('The new Workspace did not mount'); });
    vi.mocked(wallHandles.getWallHandle).mockRestore();
    expect(getWorkspacesSnapshot().workspaces.map(ws => ws.id)).toEqual([source, 'workspace:2']);
    expect(getWallHandle(source)!.surfaceIds()).toEqual(['surface:a', 'surface:b']);
    expect(getActiveWorkspaceId()).toBe(source);
  });

  it('fences a pre-departure save collected during new Workspace mounting', async () => {
    const source = await twoWalls();
    let finishProbe!: (cwd: string | null) => void;
    let staleSave!: Promise<void>;
    vi.spyOn(fake, 'getCwd').mockImplementation(id => id === 'surface:a' ? new Promise(resolve => { finishProbe = resolve; }) : Promise.resolve('/other'));
    const unsubscribe = workspaceStore.subscribeToWorkspaces(() => {
      if (!staleSave && getWorkspacesSnapshot().workspaces.length === 3) staleSave = getWallHandle(source)!.flushPersistence();
    });
    let moved!: NonNullable<Awaited<ReturnType<typeof moveSurface>>>;
    await act(async () => { moved = (await moveSurface('surface:a', request({ new: true })))!; });
    unsubscribe();
    expect(finishProbe).toBeTypeOf('function');
    await act(async () => { finishProbe('/stale'); await staleSave; });
    expect(previousWorkspaceSession(source)?.panes.map(p => p.id)).toEqual(['surface:b']);
    expect(previousWorkspaceSession(moved.workspaceId)?.panes.map(p => p.id)).toEqual(['surface:a']);
  });

  it('keeps committed membership if destination focus fails after the empty source closes', async () => {
    const source = await twoWalls(['surface:a']);
    vi.spyOn(workspaceStore, 'setActiveWorkspace').mockImplementation(() => { throw new Error('focus failed'); });
    await act(async () => { await expect(moveSurface('surface:a', request({ workspace: 'workspace:2' }, true))).rejects.toThrow('focus failed'); });
    expect(getWorkspacesSnapshot().workspaces.map(ws => ws.id)).toEqual(['workspace:2']);
    expect(getWallHandle(source)).toBeNull();
    expect(getWallHandle('workspace:2')!.ownsSurface('surface:a')).toBe(true);
    expect(previousWorkspaceSession(source)).toBeNull();
    expect(previousWorkspaceSession('workspace:2')?.panes.map(p => p.id)).toContain('surface:a');
  });

  it('refills the sidebar its last Surface leaves, rather than closing it', async () => {
    const source = await twoWalls(['surface:a']);
    await act(async () => { workspaceStore.pinSidebar(source); });
    await flush();
    await act(async () => { await moveSurface('surface:a', request({ workspace: 'workspace:2' }, true)); });
    await flush();
    expect(getWorkspacesSnapshot().workspaces.map(ws => ws.id)).toEqual([source, 'workspace:2']);
    expect(getWorkspacesSnapshot().sidebar?.id).toBe(source);
    const refilled = getWallHandle(source)!.surfaceIds();
    expect(refilled).toHaveLength(1);
    expect(refilled).not.toContain('surface:a');
    expect(getWallHandle('workspace:2')!.ownsSurface('surface:a')).toBe(true);
  });

  it('refuses same-Workspace moves before inspecting dirty Tool state', async () => {
    await twoWalls();
    await act(async () => { await expect(moveSurface('surface:a', request({ workspace: 'workspace:1' }))).rejects.toThrow('already in that Workspace'); });
  });

  it('moves a Door into a pane without terminating it and keeps a nonempty source', async () => {
    const source = await twoWalls();
    // The same minimize proposal used by a header button.
    const minimize = wallFor(source).querySelector<HTMLButtonElement>('[aria-label="Minimize"]');
    expect(minimize).not.toBeNull();
    await act(async () => minimize!.click());
    const minimized = getWallHandle(source)!.surfaceIds().find(id => !leafIdsIn(source).includes(id))!;
    expect(minimized).toBeTruthy();
    await act(async () => { await moveSurface(minimized, request({ workspace: 'workspace:2' })); });
    expect(leafIdsIn('workspace:2')).toContain(minimized);
    expect(getWallHandle(source)!.surfaceIds()).not.toContain(minimized);
  });

  it.each(['browser', 'tool'] as const)('requires consent for %s iframes; cancellation preserves membership and dirty Tools cannot bypass refusal', async kind => {
    const source = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', activate: false });
    if (kind === 'tool') terminalRegistry.applyTerminalSemanticEvents('frame', [{ type: 'commandLine', commandLine: 'file-editor' }, { type: 'commandStart', source: 'osc633_boundaries' }]);
    const meta = kind === 'browser' ? browserLeafMeta('Frame', { surfaceType: 'browser', renderMode: 'iframe', url: 'http://localhost:3000/saved' })
      : toolLeafMeta('Editor', { surfaceType: 'tool', command: 'file-editor', toolArgv: ['dor', 'builtin:file', '/tmp/file.txt'], renderMode: 'iframe', toolRender: 'iframe', url: 'http://localhost:3000/saved' });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPlans={{ [source]: { restoredLathLayout: { version: 1, tree: leafTree('frame'), leafMeta: { frame: meta } } }, 'workspace:2': { initialPaneIds: ['pane-x'] } }} /></>);
    await act(async () => { await expect(moveSurface('frame', request({ workspace: 'workspace:2' }))).rejects.toThrow('dangerously-destroy'); });
    let pending!: Promise<Awaited<ReturnType<typeof moveSurface>>>;
    await act(async () => { pending = moveSurface('frame', request({ workspace: 'workspace:2' }), true); });
    expect(getWorkspaceUiSnapshot().confirmation).not.toBeNull();
    expect(document.body.textContent).toContain('saved URL');
    expect(getWallHandle(source)!.ownsSurface('frame')).toBe(true);
    await act(async () => { settleConfirmation(getWorkspaceUiSnapshot().confirmation!, false); await pending; });
    expect(getWallHandle(source)!.ownsSurface('frame')).toBe(true);
    if (kind === 'tool') {
      recordToolDirty('frame', true);
      await act(async () => { await expect(moveSurface('frame', { ...request({ workspace: 'workspace:2' }), dangerouslyDestroyIframePageState: true })).rejects.toThrow('edits'); });
      recordToolDirty('frame', false);
      await act(async () => { pending = moveSurface('frame', request({ workspace: 'workspace:2' }), true); });
      recordToolDirty('frame', true);
      await act(async () => { settleConfirmation(getWorkspaceUiSnapshot().confirmation!, true); await expect(pending).rejects.toThrow('edits'); });
      expect(getWallHandle(source)!.ownsSurface('frame')).toBe(true);
      recordToolDirty('frame', false);
    }
    await act(async () => { pending = moveSurface('frame', request({ workspace: 'workspace:2' }), true); });
    await act(async () => { settleConfirmation(getWorkspaceUiSnapshot().confirmation!, true); await pending; });
    expect(getWallHandle('workspace:2')!.ownsSurface('frame')).toBe(true);
  });

  it('drops a browser\'s key as it leaves its Workspace, keeping its session', async () => {
    const source = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', activate: false });
    const meta = browserLeafMeta('default', { surfaceType: 'browser', renderMode: 'iframe', url: 'http://localhost:3000/', session: 'dormouse_workspace-1_default', key: 'default' });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPlans={{ [source]: { restoredLathLayout: { version: 1, tree: leafTree('web'), leafMeta: { web: meta } } }, 'workspace:2': { initialPaneIds: ['pane-x'] } }} /></>);
    const prepared = getWallHandle(source)!.prepareSurfaceMove('web');
    expect(prepared.meta.params?.key).toBeUndefined();
    expect(prepared.meta.params?.session).toBe('dormouse_workspace-1_default');
  });

  it('refuses to move a Tool whose command is not yet written', async () => {
    const source = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', activate: false });
    const meta = { component: 'tool', tabComponent: 'tool', title: 'viewer', params: { surfaceType: 'tool', command: 'view a.md', toolName: 'viewer', toolUnstarted: true } };
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPlans={{ [source]: { restoredLathLayout: { version: 1, tree: leafTree('tool'), leafMeta: { tool: meta } } }, 'workspace:2': { initialPaneIds: ['pane-x'] } }} /></>);
    expect(() => getWallHandle(source)!.prepareSurfaceMove('tool')).toThrow('Wait for the Tool to start');
  });

  /** A source holding only a plain iframe, beside two terminal Workspaces. */
  async function iframeWalls() {
    const source = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', activate: false });
    createWorkspace({ id: 'workspace:3', activate: false });
    const meta = browserLeafMeta('Frame', { surfaceType: 'browser', renderMode: 'iframe', url: 'http://localhost:3000/saved' });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPlans={{ [source]: { restoredLathLayout: { version: 1, tree: leafTree('frame'), leafMeta: { frame: meta } } }, 'workspace:2': { initialPaneIds: ['pane-x'] }, 'workspace:3': { initialPaneIds: ['pane-y'] } }} /></>);
    return source;
  }

  it('answers a pending confirmation no when a Surface move starts', async () => {
    await twoWalls();
    const answer = vi.fn();
    requestConfirmation({ id: 'workspace:2', char: 'q', answer });
    await act(async () => { await moveSurface('surface:a', request({ workspace: 'workspace:2' })); });
    expect(answer).toHaveBeenCalledExactlyOnceWith(false);
    expect(getWallHandle('workspace:2')!.ownsSurface('surface:a')).toBe(true);
  });

  it('answers a pending iframe consent no when a Workspace close is requested', async () => {
    const source = await iframeWalls();
    let pending!: Promise<Awaited<ReturnType<typeof moveSurface>>>;
    await act(async () => { pending = moveSurface('frame', request({ workspace: 'workspace:2' }), true); });
    expect(getWorkspaceUiSnapshot().confirmation?.title).toBe('Move iframe?');
    await act(async () => { requestWorkspaceClose('workspace:2'); expect(await pending).toBeNull(); });
    expect(getWallHandle(source)!.ownsSurface('frame')).toBe(true);
    expect(isWorkspaceTransferPending(source)).toBe(false);
    // The released destination is no longer guarded, so its untouched close runs.
    await act(async () => { await vi.waitFor(() => expect(getWorkspacesSnapshot().workspaces.map(ws => ws.id)).toEqual([source, 'workspace:3'])); });
    expect(getWallHandle(source)!.ownsSurface('frame')).toBe(true);
  });

  it('does not let an older close awaiting its Wall replace a newer iframe consent', async () => {
    const source = await iframeWalls();
    vi.spyOn(getWallHandle('workspace:2')!, 'needsCloseConfirmation').mockReturnValue(true);
    let pending!: Promise<Awaited<ReturnType<typeof moveSurface>>>;
    await act(async () => {
      requestWorkspaceClose('workspace:2');
      pending = moveSurface('frame', request({ workspace: 'workspace:3' }), true);
    });
    expect(getWorkspaceUiSnapshot().confirmation?.title).toBe('Move iframe?');
    expect(getWorkspaceUiSnapshot().confirmation?.id).toBe(source);
    await act(async () => { settleConfirmation(getWorkspaceUiSnapshot().confirmation!, false); await pending; });
  });

  it('does not let a move whose Tool started serving during its flush replace a newer close question', async () => {
    const source = await iframeWalls();
    const handle = getWallHandle(source)!;
    vi.spyOn(getWallHandle('workspace:3')!, 'needsCloseConfirmation').mockReturnValue(true);
    // Not an iframe when the move starts; serving one by the time the flush ends.
    const prepare = handle.prepareSurfaceMove;
    let calls = 0;
    vi.spyOn(handle, 'prepareSurfaceMove').mockImplementation(id => ({ ...prepare(id), iframe: ++calls > 1 }));
    let flushed!: () => void;
    vi.spyOn(handle, 'flushPersistence').mockReturnValue(new Promise<void>(resolve => { flushed = resolve; }));
    let pending!: Promise<Awaited<ReturnType<typeof moveSurface>>>;
    await act(async () => { pending = moveSurface('frame', request({ workspace: 'workspace:2' }), true); });
    expect(getWorkspaceUiSnapshot().confirmation).toBeNull();
    await act(async () => { requestWorkspaceClose('workspace:3'); });
    await act(async () => { await vi.waitFor(() => expect(getWorkspaceUiSnapshot().confirmation?.id).toBe('workspace:3')); });
    const close = getWorkspaceUiSnapshot().confirmation;
    await act(async () => { flushed(); await Promise.resolve(); });
    expect(getWorkspaceUiSnapshot().confirmation).toBe(close);
    await act(async () => { expect(await pending).toBeNull(); });
    expect(handle.ownsSurface('frame')).toBe(true);
    expect(isWorkspaceTransferPending(source)).toBe(false);
  });

  it('lets a second GUI iframe move supersede the first one’s consent and complete', async () => {
    const source = await iframeWalls();
    let first!: Promise<Awaited<ReturnType<typeof moveSurface>>>;
    let second!: Promise<Awaited<ReturnType<typeof moveSurface>>>;
    await act(async () => { first = moveSurface('frame', request({ workspace: 'workspace:2' }), true); });
    const firstConsent = getWorkspaceUiSnapshot().confirmation;
    await act(async () => { second = moveSurface('frame', request({ workspace: 'workspace:3' }), true); });
    await act(async () => { expect(await first).toBeNull(); });
    // The superseded move's cleanup leaves the second one's guards in place.
    expect(isWorkspaceTransferPending(source)).toBe(true);
    expect(isWorkspaceTransferPending('workspace:3')).toBe(true);
    expect(getWorkspaceUiSnapshot().confirmation).not.toBe(firstConsent);
    await act(async () => { settleConfirmation(getWorkspaceUiSnapshot().confirmation!, true); await second; });
    expect(getWallHandle('workspace:3')!.ownsSurface('frame')).toBe(true);
    expect(getWallHandle('workspace:2')!.ownsSurface('frame')).toBe(false);
    expect([source, 'workspace:2', 'workspace:3'].some(isWorkspaceTransferPending)).toBe(false);
  });

  it('rechecks a Tool that becomes dirty in the final preparation microtask', async () => {
    const source = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', activate: false });
    terminalRegistry.applyTerminalSemanticEvents('editor', [{ type: 'commandLine', commandLine: 'file-editor' }, { type: 'commandStart', source: 'osc633_boundaries' }]);
    const meta = toolLeafMeta('Editor', { surfaceType: 'tool', command: 'file-editor', toolArgv: ['dor', 'builtin:file', '/tmp/file.txt'], renderMode: 'iframe', toolRender: 'iframe', url: 'http://localhost:3000/saved' });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPlans={{ [source]: { restoredLathLayout: { version: 1, tree: leafTree('editor'), leafMeta: { editor: meta } } }, 'workspace:2': { initialPaneIds: ['pane-x'] } }} /></>);
    const handle = getWallHandle(source)!;
    const prepare = handle.prepareSurfaceMove;
    let calls = 0;
    vi.spyOn(handle, 'prepareSurfaceMove').mockImplementation(id => {
      const prepared = prepare(id);
      if (++calls === 2) queueMicrotask(() => recordToolDirty(id, true));
      return prepared;
    });
    await act(async () => { await expect(moveSurface('editor', { ...request({ workspace: 'workspace:2' }), dangerouslyDestroyIframePageState: true })).rejects.toThrow('edits'); });
    expect(handle.ownsSurface('editor')).toBe(true);
    expect(getWallHandle('workspace:2')!.ownsSurface('editor')).toBe(false);
  });

  it('asks again when a Surface becomes an iframe during the persistence flush: dor refuses, the GUI prompts', async () => {
    const source = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', activate: false });
    const meta = browserLeafMeta('Frame', { surfaceType: 'browser', renderMode: 'iframe', url: 'http://localhost:3000/saved' });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPlans={{ [source]: { restoredLathLayout: { version: 1, tree: leafTree('frame'), leafMeta: { frame: meta } } }, 'workspace:2': { initialPaneIds: ['pane-x'] } }} /></>);
    // Only the first preparation, before the flush, sees no iframe yet.
    const notYetServing = () => {
      const handle = getWallHandle(source)!;
      const real = handle.prepareSurfaceMove;
      return vi.spyOn(handle, 'prepareSurfaceMove').mockImplementationOnce(id => ({ ...real(id), iframe: false }));
    };
    const cli = notYetServing();
    await act(async () => { await expect(moveSurface('frame', request({ workspace: 'workspace:2' }))).rejects.toThrow('dangerously-destroy'); });
    expect(cli.mock.calls.length).toBeGreaterThan(1);
    expect(getWallHandle(source)!.ownsSurface('frame')).toBe(true);
    cli.mockRestore();
    notYetServing();
    let pending!: Promise<Awaited<ReturnType<typeof moveSurface>>>;
    await act(async () => { pending = moveSurface('frame', request({ workspace: 'workspace:2' }), true); });
    expect(getWorkspaceUiSnapshot().confirmation).not.toBeNull();
    expect(getWallHandle(source)!.ownsSurface('frame')).toBe(true);
    await act(async () => { settleConfirmation(getWorkspaceUiSnapshot().confirmation!, false); expect(await pending).toBeNull(); });
    expect(getWallHandle(source)!.ownsSurface('frame')).toBe(true);
  });
  describe('into another Window', () => {
    const arrival = () => ({ surfaceId: 'surface:a', workspaceId: 'workspace:9' });
    afterEach(() => setOtherWindowWorkspaces([]));

    it('lists other Windows under their own headers and carries the Surface there in a background Workspace', async () => {
      const transferWorkspace = vi.fn(async () => {});
      Object.assign(fake, { transferWorkspace });
      setOtherWindowWorkspaces([{ window: 'ws-2', workspaces: [{ id: 'workspace:9', name: 'far' }] }]);
      const source = await twoWalls();
      await act(async () => { root.render(<><WorkspaceStrip /><WorkspaceWindow initialPlans={{ [source]: { initialPaneIds: ['surface:a', 'surface:b'] }, 'workspace:2': { initialPaneIds: ['pane-x'] } }} /><MoveWorkspaceAction id="surface:a" sourceId={source} /></>); });
      await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Move to workspace"]')!.click());
      const list = container.querySelector('[role="dialog"][aria-label="Move to workspace"]')!;
      expect([...list.querySelectorAll(':scope > div')].map(heading => heading.textContent)).toEqual(['Move to workspace', 'This window', 'window:ws-2']);
      await act(async () => list.querySelector<HTMLButtonElement>('button[aria-label="workspace:9 — far"]')!.click());
      await flush();
      const hop = (transferWorkspace.mock.calls[0] as unknown[])[0] as string;
      expect(transferWorkspace).toHaveBeenCalledWith(hop, 'ws-2', { surfaceArrival: arrival() });
      expect(getWallHandle(hop)!.surfaceIds()).toEqual(['surface:a']);
      // Nothing follows the hop: the destination Window activates its own.
      expect(getActiveWorkspaceId()).toBe(source);
    });

    it('returns the Surface to its source when the transfer is handed back', async () => {
      Object.assign(fake, { transferWorkspace: vi.fn(async () => { throw new Error('target closed'); }) });
      const source = await twoWalls();
      await act(async () => { requestSurfaceMoveToWindow('surface:a', 'ws-2', 'workspace:9'); });
      await flush();
      expect(getWallHandle(source)!.surfaceIds()).toContain('surface:a');
      expect(getWorkspacesSnapshot().workspaces.map(workspace => workspace.id)).toEqual([source, 'workspace:2']);
      expect(getWorkspaceUiSnapshot().moveError).toEqual({ id: source, reason: 'target closed' });
    });

    it('takes a sole Surface, and the destination Window moves it on into the picked Workspace', async () => {
      const transferWorkspace = vi.fn(async () => {});
      Object.assign(fake, { transferWorkspace });
      await twoWalls(['surface:a']);
      await act(async () => { requestSurfaceMoveToWindow('surface:a', 'ws-2', 'workspace:9'); });
      await flush();
      const hop = (transferWorkspace.mock.calls[0] as unknown[])[0] as string;
      expect(getWorkspacesSnapshot().workspaces.map(workspace => workspace.id)).toEqual(['workspace:2', hop]);
      // The destination's leg, played here with workspace:2 as the destination.
      await act(async () => { await adoptSurfaceArrival({ ...arrival(), workspaceId: 'workspace:2' }, hop); });
      expect(getWallHandle('workspace:2')!.surfaceIds()).toEqual(['pane-x', 'surface:a']);
      expect(getWorkspacesSnapshot().workspaces.map(workspace => workspace.id)).toEqual(['workspace:2']);
      expect(getActiveWorkspaceId()).toBe('workspace:2');
    });

    it('leaves an arrival it cannot move on in its carrier, shown with the reason', async () => {
      const source = await twoWalls(['surface:a']);
      await act(async () => { setActiveWorkspace('workspace:2'); });
      await act(async () => { await adoptSurfaceArrival(arrival(), source); });
      expect(getWallHandle(source)!.surfaceIds()).toEqual(['surface:a']);
      expect(getActiveWorkspaceId()).toBe(source);
      expect(getWorkspaceUiSnapshot().moveError?.id).toBe(source);
    });
  });
});

describe('Reopen a closed Workspace', () => {
  const WEB = { surfaceType: 'browser', renderMode: 'iframe', url: 'http://localhost:5173/docs' };

  /** ws-2 holds one iframe browser: every member reopenable. */
  async function renderWithBrowserWorkspace(): Promise<string> {
    const first = getActiveWorkspaceId();
    setWorkspaceBootPlan('workspace:2', { restoredLathLayout: {
      version: 1, tree: leafTree('web'), leafMeta: { web: browserLeafMeta('docs', WEB) },
    } });
    createWorkspace({ id: 'workspace:2', name: 'docs', activate: false });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    return first;
  }

  it('closes a Workspace holding only reopenable members unasked and reopens it whole, at its slot', async () => {
    const first = await renderWithBrowserWorkspace();
    createWorkspace({ id: 'workspace:3', activate: false });
    await flush();
    await act(async () => { requestWorkspaceClose('workspace:2'); });
    await flush();
    expect(getWorkspaceUiSnapshot().confirmation).toBeNull();
    expect(getWorkspacesSnapshot().workspaces.map(ws => ws.id)).toEqual([first, 'workspace:3']);
    expect(_reopenRecordsForTesting().map(record => record.kind)).toEqual(['workspace']);

    await act(async () => { reopenClosed({ gesture: true }); });
    await flush();
    const ids = getWorkspacesSnapshot().workspaces.map(ws => ws.id);
    const reopened = ids[1];
    expect(ids).toEqual([first, reopened, 'workspace:3']);
    expect(reopened).not.toBe('workspace:2');
    expect(getActiveWorkspaceId()).toBe(reopened);
    expect(getWorkspacesSnapshot().workspaces[1].name).toBe('docs');
    const [leaf] = leafIdsIn(reopened);
    expect(leaf).not.toBe('web');
    expect(getWallHandle(reopened)!.serializeNow().lathLayout).toMatchObject({ leafMeta: { [leaf]: { params: WEB } } });
  });

  it('answers dor reopen with the Workspace it reopened, leaving the active one active', async () => {
    const first = await renderWithBrowserWorkspace();
    await act(async () => { expect(await closeWorkspaceWithSurfaces('workspace:2', 'silent')).toBeNull(); });
    await flush();
    let response: { ok: boolean; result?: { kind: string; workspaceId: string } } | undefined;
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
        method: WINDOW_CONTROL_METHODS.reopen, params: {}, respond: (r: typeof response) => { response = r; },
      } }));
    });
    await flush();
    const reopened = getWorkspacesSnapshot().workspaces[1].id;
    expect(response).toEqual({ ok: true, result: { status: 'reopened', kind: 'workspace', workspaceId: reopened } });
    expect(getActiveWorkspaceId()).toBe(first);
  });

  it('leaves no record when a member made the close confirm', async () => {
    await renderWithBrowserWorkspace();
    vi.spyOn(getWallHandle('workspace:2')!, 'needsCloseConfirmation').mockReturnValue(true);
    await act(async () => { expect(await closeWorkspaceWithSurfaces('workspace:2', 'silent')).toBeNull(); });
    await flush();
    expect(getWorkspacesSnapshot().workspaces.map(ws => ws.id)).not.toContain('workspace:2');
    expect(_reopenRecordsForTesting()).toHaveLength(0);
  });
});

it('never moves a Wall\'s DOM when the strip reorders, which would reload its iframes', async () => {
  const first = getActiveWorkspaceId();
  createWorkspace({ id: 'workspace:2', activate: false });
  createWorkspace({ id: 'workspace:3', activate: false });
  await render();
  const before = walls();
  await act(async () => { workspaceStore.moveWorkspace('workspace:3', 0); });
  await flush();
  expect(getWorkspacesSnapshot().workspaces.map(ws => ws.id)).toEqual(['workspace:3', first, 'workspace:2']);
  expect(walls()).toEqual(before);
});

describe('Labs: a Workspace close that would ask, kept pending', () => {
  beforeEach(() => {
    Object.assign(fake, { offersLabs: true });
    setDelayedKillSetting(true);
    // Every shell has been typed into, so every Workspace close would ask.
    vi.spyOn(terminalRegistry, 'isUntouched').mockReturnValue(false);
    vi.spyOn(terminalRegistry, 'getTerminalInstance').mockReturnValue({} as ReturnType<typeof terminalRegistry.getTerminalInstance>);
  });
  afterEach(() => {
    _resetPendingKillsForTesting();
    _resetLabsSettingsForTesting();
  });

  async function pendSecond(): Promise<string> {
    const first = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', name: 'build', activate: false });
    createWorkspace({ id: 'workspace:3', activate: false });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    await act(async () => { requestWorkspaceClose('workspace:2'); });
    await flush();
    return first;
  }

  it('leaves the strip at once, asking nothing, with its Wall still mounted', async () => {
    const first = await pendSecond();
    expect(getWorkspaceUiSnapshot().confirmation).toBeNull();
    expect(getWorkspacesSnapshot().workspaces.map(ws => ws.id)).toEqual([first, 'workspace:3']);
    expect(wallFor('workspace:2')).not.toBeNull();
    expect(getPendingKills().map(kill => [kill.kind, kill.id, kill.title])).toEqual([['workspace', 'workspace:2', 'build']]);
    const listed = await new Promise<{ ok: boolean; error?: string }>(resolve => {
      act(() => { window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
        method: SURFACE_CONTROL_METHODS.list, params: { workspace: 'workspace-name:build' }, respond: resolve,
      } })); });
    });
    expect(listed).toEqual({ ok: false, error: "workspace 'workspace-name:build' is a pending kill" });
  });

  it('refuses dor commands into its hidden Wall, by a member\'s id or from a member', async () => {
    await pendSecond();
    const [leaf] = leafIdsIn('workspace:2');
    const send = (detail: Record<string, unknown>) => new Promise<{ ok: boolean; error?: string }>(resolve => {
      act(() => { window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: { ...detail, respond: resolve } })); });
    });
    expect(await send({ method: SURFACE_CONTROL_METHODS.read, params: { surface: leaf } }))
      .toEqual({ ok: false, error: `workspace '${'workspace:2'}' is a pending kill` });
    expect(await send({ method: SURFACE_CONTROL_METHODS.split, surfaceId: leaf, params: {} }))
      .toEqual({ ok: false, error: `workspace '${'workspace:2'}' is a pending kill` });
    expect(leafIdsIn('workspace:2')).toEqual([leaf]);
  });

  it('restores to its slot with the same Wall and Surfaces', async () => {
    const first = await pendSecond();
    const leaves = leafIdsIn('workspace:2');
    await act(async () => { restorePendingKill(pendingKillKey('workspace', 'workspace:2')); });
    await flush();
    expect(getWorkspacesSnapshot().workspaces.map(ws => ws.id)).toEqual([first, 'workspace:2', 'workspace:3']);
    expect(getActiveWorkspaceId()).toBe('workspace:2');
    expect(leafIdsIn('workspace:2')).toEqual(leaves);
  });

  it('selects the restored Workspace\'s tab', async () => {
    createWorkspace({ id: 'workspace:2', name: 'build', activate: false });
    createWorkspace({ id: 'workspace:3', activate: false });
    const onEvent = vi.fn();
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} onEvent={onEvent} /></>);
    await act(async () => { requestWorkspaceClose('workspace:2'); });
    await flush();
    onEvent.mockClear();
    await act(async () => { restorePendingKill(pendingKillKey('workspace', 'workspace:2')); });
    await flush();
    const selections = onEvent.mock.calls.map(([event]) => event).filter((event) => event.type === 'selectionChange');
    expect(selections.at(-1)).toEqual({ type: 'selectionChange', id: 'workspace:2', kind: 'workspace' });
  });

  it('brings a pending Workspace back first when restoring a Surface pended inside it', async () => {
    const first = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', name: 'build' });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    const [leaf] = leafIdsIn('workspace:2');
    await act(async () => {
      wallFor('workspace:2').querySelector<HTMLButtonElement>(`[data-lath-leaf="${leaf}"] button[aria-label="Kill"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();
    await act(async () => { requestWorkspaceClose('workspace:2'); });
    await flush();
    expect(getWorkspacesSnapshot().workspaces.map(ws => ws.id)).toEqual([first]);
    await act(async () => { restorePendingKill(pendingKillKey('surface', leaf)); });
    await flush();
    expect(getWorkspacesSnapshot().workspaces.map(ws => ws.id)).toEqual([first, 'workspace:2']);
    expect(getActiveWorkspaceId()).toBe('workspace:2');
    expect(leafIdsIn('workspace:2')).toContain(leaf);
  });

  it('asks as before, pending nothing, when a member\'s aux terminal runs a command', async () => {
    vi.spyOn(auxTerminal, 'getAux').mockImplementation(id => /^surface:/.test(id) ? { id: 'surface:aux', parentId: id } : undefined);
    vi.spyOn(auxTerminal, 'auxHasWork').mockResolvedValue(true);
    createWorkspace({ id: 'workspace:2', name: 'build', activate: false });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    await act(async () => { requestWorkspaceClose('workspace:2'); });
    await flush();
    expect(getPendingKills()).toEqual([]);
    expect(getWorkspaceUiSnapshot().confirmation?.id).toBe('workspace:2');
  });

  it('takes back the unused replacement for a pended last Workspace when it returns', async () => {
    const only = getActiveWorkspaceId();
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    // The replacement's own shell reads as untouched: nobody has used it.
    vi.spyOn(terminalRegistry, 'isUntouched').mockImplementation(id => !leafIdsIn(only).includes(id));
    await act(async () => { requestWorkspaceClose(only); });
    await flush();
    const [replacement] = getWorkspacesSnapshot().workspaces.map(ws => ws.id);
    expect(replacement).not.toBe(only);
    await act(async () => { restorePendingKill(pendingKillKey('workspace', only)); });
    await act(async () => { await vi.waitFor(() => expect(getWorkspacesSnapshot().workspaces.map(ws => ws.id)).toEqual([only])); });
    // Its going is no close of the user's, so Reopen has nothing to bring back.
    expect(_reopenRecordsForTesting()).toHaveLength(0);
  });

  it.each(['renamed', 'iframe'])('keeps a replacement the user used during the countdown (%s)', async use => {
    const only = getActiveWorkspaceId();
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    await act(async () => { requestWorkspaceClose(only); });
    await flush();
    const replacement = getActiveWorkspaceId();
    const handle = getWallHandle(replacement)!;
    const [shell] = handle.surfaceIds();
    vi.spyOn(terminalRegistry, 'isUntouched').mockImplementation(id => id === shell);
    if (use === 'renamed') {
      await act(async () => { workspaceStore.renameWorkspace(replacement, 'debug'); });
    } else {
      const respond = vi.fn();
      await act(async () => {
        await handle.handleDorControl({
          requestId: 'frame', method: SURFACE_CONTROL_METHODS.iframe,
          params: { url: 'http://localhost:5173/' }, respond,
        });
      });
      expect(respond).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ status: 'replaced' }) }));
    }
    const members = handle.surfaceIds();
    await act(async () => { restorePendingKill(pendingKillKey('workspace', only)); });
    await flush();
    expect(getWorkspacesSnapshot().workspaces.map(ws => ws.id)).toEqual([only, replacement]);
    expect(getWallHandle(replacement)?.surfaceIds()).toEqual(members);
  });

  it('keeps a replacement that owns a pending kill, which stays undoable', async () => {
    const only = getActiveWorkspaceId();
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    await act(async () => { requestWorkspaceClose(only); });
    await flush();
    const replacement = getActiveWorkspaceId();
    const handle = getWallHandle(replacement)!;
    const [shell] = handle.surfaceIds();
    // Only the replacement's first shell is untouched; the split's has been typed into.
    vi.spyOn(terminalRegistry, 'isUntouched').mockImplementation(id => id === shell);
    await act(async () => {
      await handle.handleDorControl({ requestId: 'split', method: SURFACE_CONTROL_METHODS.split, surfaceId: shell, params: {}, respond: vi.fn() });
    });
    await flush();
    const typed = handle.surfaceIds().find(id => id !== shell)!;
    await act(async () => {
      wallFor(replacement).querySelector<HTMLButtonElement>(`[data-lath-leaf="${typed}"] button[aria-label="Kill"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();
    expect(getPendingKills().map(kill => kill.id)).toContain(typed);
    const dispose = vi.spyOn(terminalRegistry, 'disposeSession');
    await act(async () => { restorePendingKill(pendingKillKey('workspace', only)); });
    await flush();
    expect(getWorkspacesSnapshot().workspaces.map(ws => ws.id)).toEqual([only, replacement]);
    expect(getPendingKills().map(kill => kill.id)).toEqual([typed]);
    expect(dispose).not.toHaveBeenCalledWith(typed);
  });

  it('takes back the unused replacement for a pended last Workspace beside the sidebar', async () => {
    const only = getActiveWorkspaceId();
    createWorkspace({ id: 'workspace:2', activate: false });
    await render(<><WorkspaceStrip /><WorkspaceWindow initialPaneIds={['surface:a']} /></>);
    await act(async () => { workspaceStore.pinSidebar('workspace:2'); });
    await flush();
    vi.spyOn(terminalRegistry, 'isUntouched').mockImplementation(id => !leafIdsIn(only).includes(id));
    await act(async () => { requestWorkspaceClose(only); });
    await flush();
    const ids = () => getWorkspacesSnapshot().workspaces.map(ws => ws.id);
    expect(ids()).toHaveLength(2);
    expect(ids()).not.toContain(only);
    await act(async () => { restorePendingKill(pendingKillKey('workspace', only)); });
    await act(async () => { await vi.waitFor(() => expect(ids()).toEqual(['workspace:2', only])); });
  });

  it.each([false, true])('a running finalizer restores a refused Workspace only outside teardown (%s)', async (teardown) => {
    const first = await pendSecond();
    const handle = getWallHandle('workspace:2')!;
    let answer!: (refusal: string | null) => void;
    const closing = vi.spyOn(handle, 'closeAll').mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    await act(async () => { finalizePendingKill(pendingKillKey('workspace', 'workspace:2')); });
    expect(closing).toHaveBeenCalledOnce();
    let drained = false;
    const drain = finalizePendingKills(undefined, { teardown }).then(() => { drained = true; });
    await act(async () => { await Promise.resolve(); });
    expect(drained).toBe(false);
    await act(async () => { answer('aux terminal has work'); await drain; });
    await flush();
    expect(getWorkspacesSnapshot().workspaces.map(ws => ws.id)).toEqual(
      teardown ? [first, 'workspace:3'] : [first, 'workspace:2', 'workspace:3'],
    );
    expect(closing).toHaveBeenCalledOnce();
  });

  it('closes through every member Surface when finalized, then lets its Wall go', async () => {
    const dispose = vi.spyOn(terminalRegistry, 'disposeSession');
    await pendSecond();
    const [leaf] = leafIdsIn('workspace:2');
    await act(async () => { finalizePendingKill(pendingKillKey('workspace', 'workspace:2')); });
    await act(async () => { await vi.waitFor(() => expect(wallFor('workspace:2')).toBeNull()); });
    expect(dispose).toHaveBeenCalledWith(leaf);
    expect(getPendingKills()).toEqual([]);
  });
});
