/**
 * @vitest-environment jsdom
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { SidebarSimpleIcon } from '@phosphor-icons/react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { WorkspaceStrip } from './WorkspaceStrip';
import { chromeKeyboardHeld, resetChromeKeyboardLeases } from './wall/chrome-keyboard-lease';
import { registerWallHandle, resetWallHandles, stubWallHandle, type WallHandle } from './wall/wall-handles';
import { ensureResizeObserver, stubResizeObserver } from './wall/wall-test-utils';
import { installFakeFrames } from './motion-test-utils';
import { mockStripLayout } from './workspace-strip-test-utils';
import { subscribeStripTweenFrames } from './workspace-tab-tween';
import { requestWorkspaceClose, toggleSidebarPin, requestWorkspaceRename, workspaceCloseConfirmation } from './wall/workspace-lifecycle';
import { resetWorkspaceSurfaces, setWorkspaceSurfaces } from '../lib/workspace-surfaces';
import { clearTerminalActivity, getActivitySnapshot, setTerminalActivity } from '../lib/terminal-registry';
import { PRESS_SHRINK_CLASS } from './design';
import { programPhaseLabel } from './ProgramStatusSlot';
import { createAlertEpisode } from '../lib/alert-episode';
import { getTodoSpotlight, resetTodoSpotlight } from '../lib/todo-spotlight';
import { resetWindowSessionAggregator, setWorkspaceTransferPending } from '../lib/window-session-aggregator';
import {
  getWorkspaceUiSnapshot,
  dismissWorkspaceUi,
  openWorkspaceMenu,
  resetWorkspaceUi,
  requestConfirmation,
  setWorkspaceMoveError,
} from '../lib/workspace-ui-store';
import {
  closeWorkspace,
  createWorkspace,
  getActiveWorkspaceId,
  getWorkspacesSnapshot,
  moveWorkspace,
  pinSidebar,
  resetWorkspaces,
  setActiveWorkspace,
  setAutoWorkspaceName,
  setSidebarCollapsed,
  setWorkspaceAlertDelivery,
  unpinSidebar,
} from '../lib/workspace-store';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function stubHandle(workspaceId: string, overrides: Partial<WallHandle> = {}): WallHandle {
  const handle = stubWallHandle(workspaceId, overrides);
  registerWallHandle(handle);
  return handle;
}

function tabs(): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[data-workspace-tab]')];
}

function tabNames(): string[] {
  return tabs().map((tab) => tab.querySelector('span')!.textContent!);
}

function tabFor(id: string): HTMLElement {
  return container.querySelector<HTMLElement>(`[data-workspace-tab="${id}"]`)!;
}

function activateButton(id: string): HTMLButtonElement {
  return tabFor(id).querySelector<HTMLButtonElement>('button')!;
}

function todoPill(id: string): HTMLButtonElement | null {
  return tabFor(id).querySelector<HTMLButtonElement>('[data-workspace-tab-todo]');
}

function blockedMark(id: string): HTMLButtonElement | null {
  return tabFor(id).querySelector<HTMLButtonElement>('[data-workspace-tab-blocked]');
}

async function render(node = <WorkspaceStrip />): Promise<void> {
  await act(async () => root.render(node));
}

function pointer(type: string, init: Partial<PointerEvent> = {}): PointerEvent {
  return new MouseEvent(type, { bubbles: true, cancelable: true, ...init }) as unknown as PointerEvent;
}

/** React tracks a controlled input's value, so a plain assignment is invisible
 *  to `onChange`; go through the prototype setter it patched. */
function typeInto(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  ensureResizeObserver();
  resetWorkspaces();
  resetWorkspaceUi();
  resetWindowSessionAggregator();
  resetWorkspaceSurfaces();
  resetWallHandles();
  resetChromeKeyboardLeases();
  clearTerminalActivity();
  resetTodoSpotlight();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe('WorkspaceStrip', () => {
  it('renders a tab per Workspace, marks the active one, and creates from +', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await render();
    expect(tabNames()).toEqual(['Workspace 1']);
    expect(tabFor(first).dataset.workspaceTabShown).toBe('true');

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-workspace-new]')!.click();
    });
    expect(tabNames()).toEqual(['Workspace 1', 'Workspace 2']);
    expect(tabFor(first).dataset.workspaceTabShown).toBe('false');
  });

  it('activates on click', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    await render();
    expect(getActiveWorkspaceId()).toBe('workspace:2');
    expect(tabFor(first).querySelector('[data-workspace-tab-close]')).toBeNull();
    expect(tabFor('workspace:2').querySelector('[data-workspace-tab-close]')).not.toBeNull();
    await act(async () => { activateButton(first).click(); });
    expect(getActiveWorkspaceId()).toBe(first);
    expect(tabFor(first).querySelector('[data-workspace-tab-close]')).not.toBeNull();
    expect(tabFor('workspace:2').querySelector('[data-workspace-tab-close]')).toBeNull();
  });

  it('shows the TODO pill on every tab and the alarm inset on hidden ones, counting them in the label', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    setWorkspaceSurfaces(first, ['pane-a', 'pane-b']);
    setWorkspaceSurfaces('workspace:2', ['pane-c', 'pane-d']);
    setTerminalActivity('pane-a', { status: 'ALERT_RINGING', episode: createAlertEpisode() });
    setTerminalActivity('pane-b', { todo: true });
    setTerminalActivity('pane-c', { status: 'ALERT_RINGING', episode: createAlertEpisode() });
    await render();

    expect(activateButton(first).getAttribute('aria-label')).toBe('Workspace 1, 2 needing attention');
    expect(tabFor(first).querySelector('.todo-pill-shell')).not.toBeNull();
    expect(tabFor(first).querySelector('[data-alert-ring-inset]')).not.toBeNull();
    // The visible Workspace's panes ring for it, so its tab wears no inset, and
    // with no TODO it shows nothing at all.
    expect(tabFor('workspace:2').querySelector('.todo-pill-shell')).toBeNull();
    expect(tabFor('workspace:2').querySelector('[data-alert-ring-inset]')).toBeNull();
    expect(activateButton('workspace:2').getAttribute('aria-label')).toBe('Workspace 2');

    // A TODO shows on the visible tab as on a hidden one.
    await act(async () => { setTerminalActivity('pane-d', { todo: true }); });
    expect(tabFor('workspace:2').querySelector('.todo-pill-shell')).not.toBeNull();
    expect(tabFor('workspace:2').querySelector('[data-alert-ring-inset]')).toBeNull();
    expect(activateButton('workspace:2').getAttribute('aria-label')).toBe('Workspace 2, 2 needing attention');
  });

  it('shows the union\'s program status after the name, blocked over working', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    setWorkspaceSurfaces(first, ['pane-a', 'pane-b']);
    setTerminalActivity('pane-a', { phase: 'working' });
    await render();
    expect(tabFor(first).querySelector('[aria-label="working"]')).not.toBeNull();
    expect(activateButton(first).getAttribute('aria-label')).toBe('Workspace 1, working');

    await act(async () => { setTerminalActivity('pane-b', { phase: 'blocked' }); });
    expect(tabFor(first).querySelector('[aria-label="working"]')).toBeNull();
    expect(tabFor(first).querySelector('[aria-label="Blocked"]')).not.toBeNull();

    await act(async () => { setTerminalActivity('pane-b', { phase: null }); });
    expect(tabFor(first).querySelector('[aria-label="working"]')).not.toBeNull();
  });

  /** Nothing else on screen appears or disappears with selection, so neither
   *  does the tab's TODO pill. */
  it('keeps the TODO pill through activating and leaving its Workspace', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    setWorkspaceSurfaces(first, ['pane-a']);
    setTerminalActivity('pane-a', { todo: true });
    await render();
    const pill = tabFor(first).querySelector('.todo-pill-shell');
    expect(pill).not.toBeNull();

    await act(async () => { activateButton(first).click(); });
    expect(getActiveWorkspaceId()).toBe(first);
    expect(tabFor(first).querySelector('.todo-pill-shell')).toBe(pill);

    await act(async () => { activateButton('workspace:2').click(); });
    expect(tabFor(first).querySelector('.todo-pill-shell')).toBe(pill);
  });

  /** The inset is the ring's only presence on a tab, so a Workspace whose
   *  members merely owe a TODO must not wear it. */
  it('leaves the alarm inset off a hidden Workspace with no ringing member', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    setWorkspaceSurfaces(first, ['pane-a']);
    setTerminalActivity('pane-a', { todo: true });
    await render();

    expect(tabFor(first).querySelector('.todo-pill-shell')).not.toBeNull();
    expect(tabFor(first).querySelector('[data-alert-ring-inset]')).toBeNull();
  });

  /** The tab's summons is the Workspace's whole ringing interval, so losing the
   *  member that started it must not remount the inset and replay its burst. */
  it('keeps one burst while a Workspace stays ringing', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    setWorkspaceSurfaces(first, ['pane-a', 'pane-b']);
    setTerminalActivity('pane-a', { status: 'ALERT_RINGING', episode: { id: 'older', startedAt: 1_000 } });
    setTerminalActivity('pane-b', { status: 'ALERT_RINGING', episode: { id: 'newer', startedAt: 2_000 } });
    await render();

    const inset = tabFor(first).querySelector('[data-alert-ring-inset]');
    expect(inset).not.toBeNull();

    // The older member is attended; the Workspace is still ringing through the
    // newer one, whose later start would otherwise become a fresh summons.
    await act(async () => { setTerminalActivity('pane-a', { status: 'IDLE' }); });

    expect(tabFor(first).querySelector('[data-alert-ring-inset]')).toBe(inset);
  });

  /** The cache is the tab's memory of one ring, so a ring that ends while its
   *  Workspace is visible must not leave its start behind for the next one. */
  it('clocks the burst from the ring that began while the Workspace was visible', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    setWorkspaceSurfaces(first, ['pane-a']);
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    setTerminalActivity('pane-a', { status: 'ALERT_RINGING', episode: { id: 'first', startedAt: 1_000 } });
    await render();
    expect(tabFor(first).querySelector('[data-alert-ring-inset]')).not.toBeNull();

    // Attend that ring from its own tab, then let the member ring again while
    // the Workspace is the visible one and wears no inset.
    await act(async () => { activateButton(first).click(); });
    await act(async () => { setTerminalActivity('pane-a', { status: 'IDLE' }); });
    await act(async () => {
      setTerminalActivity('pane-a', { status: 'ALERT_RINGING', episode: { id: 'second', startedAt: 9_000 } });
    });

    // Leaving reveals the summons: a burst 100ms old, not one clocked from the
    // ring that ended eight seconds ago and already past the animation's end.
    now.mockReturnValue(9_100);
    await act(async () => { activateButton('workspace:2').click(); });
    const inset = tabFor(first).querySelector<HTMLElement>('[data-alert-ring-inset]')!;
    expect(inset.style.animationDelay).toBe('-100ms');
  });

  /** The visible tab wears no inset, so a ring attended while it was visible
   *  must not anchor the summons its tab shows once left. */
  it('clocks the burst on leaving from the rings still sounding', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    setWorkspaceSurfaces(first, ['pane-a', 'pane-b']);
    const now = vi.spyOn(Date, 'now').mockReturnValue(2_000);
    await render();
    await act(async () => { activateButton(first).click(); });
    await act(async () => {
      setTerminalActivity('pane-a', { status: 'ALERT_RINGING', episode: { id: 'older', startedAt: 1_000 } });
      setTerminalActivity('pane-b', { status: 'ALERT_RINGING', episode: { id: 'newer', startedAt: 2_000 } });
    });
    await act(async () => { setTerminalActivity('pane-a', { status: 'IDLE' }); });

    now.mockReturnValue(2_100);
    await act(async () => { activateButton('workspace:2').click(); });
    const inset = tabFor(first).querySelector<HTMLElement>('[data-alert-ring-inset]')!;
    expect(inset.style.animationDelay).toBe('-100ms');
  });

  /** docs/specs/layout.md -> "Workspace tabs": the pill is its own click
   *  target, beside the tab's button rather than inside it. */
  it('enters the next TODO from its own pill, activating the Workspace and never renaming it', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    setWorkspaceSurfaces(first, ['pane-a']);
    setTerminalActivity('pane-a', { todo: true });
    const handle = stubHandle(first, { enterNextMember: vi.fn(() => 'pane-a'), enterCommandMode: vi.fn() });
    await render();

    const pill = todoPill(first)!;
    expect(pill.tagName).toBe('BUTTON');
    expect(activateButton(first).contains(pill)).toBe(false);
    expect(pill.getAttribute('aria-label')).toBe('Next TODO in Workspace 1');
    expect(activateButton(first).getAttribute('aria-label')).toBe('Workspace 1, 1 needing attention');

    await act(async () => { pill.click(); });
    expect(getActiveWorkspaceId()).toBe(first);
    expect(handle.enterNextMember).toHaveBeenCalledTimes(1);
    expect(handle.enterNextMember).toHaveBeenCalledWith('todo');
    expect(handle.enterCommandMode).not.toHaveBeenCalled();
    // On the visible tab it moves on to the next TODO, where the tab renames.
    await act(async () => { todoPill(first)!.click(); });
    expect(handle.enterNextMember).toHaveBeenCalledTimes(2);
    expect(getWorkspaceUiSnapshot().renamingId).toBeNull();
  });

  /** A TODO cleared between render and click leaves nothing to enter. */
  it('activates in command mode from a pill with no TODO behind it, and never renames', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    setWorkspaceSurfaces(first, ['pane-a']);
    setTerminalActivity('pane-a', { todo: true });
    const handle = stubHandle(first, { enterNextMember: () => null, enterCommandMode: vi.fn() });
    await render();

    await act(async () => { todoPill(first)!.click(); });
    expect(getActiveWorkspaceId()).toBe(first);
    expect(handle.enterCommandMode).toHaveBeenCalledTimes(1);
    await act(async () => { todoPill(first)!.click(); });
    expect(handle.enterCommandMode).toHaveBeenCalledTimes(2);
    expect(getWorkspaceUiSnapshot().renamingId).toBeNull();
    // Nothing entered, so nothing to spotlight.
    expect(getTodoSpotlight()).toBeNull();
  });

  /** The tab's TODO pill is borderless text on a rounded hit area that washes
   *  on hover and harder under the press, with a pointer and a keyboard focus
   *  ring. */
  it('draws the pill borderless, with hover, press, pointer, and focus-visible states', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    setWorkspaceSurfaces(first, ['pane-a']);
    setTerminalActivity('pane-a', { todo: true });
    await render();

    const pill = todoPill(first)!.className.split(/\s+/);
    for (const token of ['rounded', 'text-xs', 'font-semibold', 'hover:bg-current/10',
      'active:bg-current/20', 'cursor-pointer', 'focus-visible:outline', 'focus-visible:outline-current']) {
      expect(pill).toContain(token);
    }
    // The press shrinks it as it does the blocked mark: a transform, outside layout.
    expect(todoPill(first)!.className).toContain(PRESS_SHRINK_CLASS);
    expect(pill.filter((token) => /(^|:)border/.test(token))).toEqual([]);
    // Nothing that changes the pill's size with its state, which would move the tab.
    expect(pill.filter((token) => /^(hover|active|focus-visible):(p[xytrbl]?|m[xytrbl]?|text|font)-/.test(token))).toEqual([]);
  });

  /** The landing spotlight is raised on the
   *  Surface the click entered, and a repeat is a new signal. */
  it('spotlights the Surface the pill lands on, again on a repeat click', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    setWorkspaceSurfaces(first, ['pane-a']);
    setTerminalActivity('pane-a', { todo: true });
    stubHandle(first, { enterNextMember: () => 'pane-a' });
    await render();

    await act(async () => { todoPill(first)!.click(); });
    expect(getTodoSpotlight()).toMatchObject({ surfaceId: 'pane-a', seq: 1 });
    await act(async () => { todoPill(first)!.click(); });
    expect(getTodoSpotlight()).toMatchObject({ surfaceId: 'pane-a', seq: 2 });
  });

  it('ignores the click a drag from the pill ends with', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    setWorkspaceSurfaces(first, ['pane-a']);
    setTerminalActivity('pane-a', { todo: true });
    const handle = stubHandle(first, { enterNextMember: vi.fn(() => 'pane-a') });
    await render();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      { left: 0, right: 100, width: 100, top: 0, bottom: 24, height: 24, x: 0, y: 0, toJSON: () => ({}) } as DOMRect,
    );
    Object.defineProperty(tabFor(first), 'setPointerCapture', { configurable: true, value: () => {} });
    Object.defineProperty(tabFor(first), 'releasePointerCapture', { configurable: true, value: () => {} });

    await act(async () => { todoPill(first)!.dispatchEvent(pointer('pointerdown', { button: 0, clientX: 50, clientY: 12 })); });
    await act(async () => { window.dispatchEvent(pointer('pointermove', { clientX: 90, clientY: 12 })); });
    // The browser dispatches the release's click in the same task as `pointerup`.
    await act(async () => {
      window.dispatchEvent(pointer('pointerup', { clientX: 90, clientY: 12 }));
      todoPill(first)!.click();
    });
    expect(handle.enterNextMember).not.toHaveBeenCalled();
    expect(getActiveWorkspaceId()).toBe('workspace:2');
    await act(async () => { todoPill(first)!.click(); });
    expect(handle.enterNextMember).toHaveBeenCalledTimes(1);
  });

  /** The blocked mark is its own button, as the pill is; the spinner stays a
   *  mark inside the tab's button. */
  it('makes the blocked mark its own button beside the name, and only while blocked', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    setWorkspaceSurfaces(first, ['pane-a']);
    setTerminalActivity('pane-a', { phase: 'working' });
    stubHandle(first, { peekNextMember: (kind) => (kind === 'blocked' ? 'claude' : null) });
    await render();
    expect(blockedMark(first)).toBeNull();
    expect(activateButton(first).querySelector('[aria-label="working"]')).not.toBeNull();

    await act(async () => { setTerminalActivity('pane-a', { phase: 'blocked' }); });
    const mark = blockedMark(first)!;
    expect(mark.tagName).toBe('BUTTON');
    expect(activateButton(first).contains(mark)).toBe(false);
    expect(activateButton(first).nextElementSibling).toBe(mark);
    expect(mark.querySelector('[aria-label="Blocked"]')).not.toBeNull();
    expect(mark.getAttribute('aria-label')).toBe('Next blocked in Workspace 1');
    expect(mark.title).toBe('Next blocked in Workspace 1');
    await act(async () => { mark.focus(); });
    expect(mark.title).toBe('Next blocked: claude');

    // Hover only dims it; only the press resizes it, with the TODO pill's own
    // press, and the glyph carries none of its own.
    const tokens = mark.className.split(/\s+/);
    expect(mark.className).toContain(PRESS_SHRINK_CLASS);
    expect(tokens).toContain('hover:opacity-70');
    expect(tokens.filter((token) => token.includes(':scale-'))).toEqual(PRESS_SHRINK_CLASS.split(' ').filter((token) => token.includes(':scale-')));
    expect(mark.querySelector('svg')!.getAttribute('class')).not.toMatch(/scale|opacity/);
  });

  it('hides the TODO pill while any member is blocked, the TODO standing, and shows it again without a flourish', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    setWorkspaceSurfaces(first, ['pane-a', 'pane-b']);
    setTerminalActivity('pane-a', { todo: true });
    await render();
    expect(todoPill(first)).not.toBeNull();
    expect(todoPill(first)!.className).toContain(PRESS_SHRINK_CLASS);

    // The block is another member's: the tab still yields the pill's place.
    await act(async () => { setTerminalActivity('pane-b', { phase: 'blocked' }); });
    expect(todoPill(first)).toBeNull();
    expect(blockedMark(first)).not.toBeNull();
    expect(getActivitySnapshot().get('pane-a')?.todo).toBe(true);
    expect(activateButton(first).getAttribute('aria-label')).toBe('Workspace 1, Blocked, 2 needing attention');

    await act(async () => { setTerminalActivity('pane-b', { phase: 'working' }); });
    expect(blockedMark(first)).toBeNull();
    expect(todoPill(first)!.dataset.flourishing).toBe('false');
    // Working beside a TODO shows both.
    expect(tabFor(first).querySelector('[aria-label="working"]')).not.toBeNull();

    // A TODO cleared while blocked leaves nothing to flourish once unblocked.
    await act(async () => { setTerminalActivity('pane-b', { phase: 'blocked' }); });
    await act(async () => { setTerminalActivity('pane-a', {}); });
    await act(async () => { setTerminalActivity('pane-b', {}); });
    expect(todoPill(first)).toBeNull();
  });

  it('enters the next blocked member from the blocked mark, never renaming or spotlighting', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    setWorkspaceSurfaces(first, ['pane-a']);
    setTerminalActivity('pane-a', { phase: 'blocked' });
    const handle = stubHandle(first, { enterNextMember: vi.fn(() => 'pane-a'), enterCommandMode: vi.fn() });
    await render();

    await act(async () => { blockedMark(first)!.click(); });
    expect(getActiveWorkspaceId()).toBe(first);
    expect(handle.enterNextMember).toHaveBeenCalledWith('blocked');
    expect(handle.enterCommandMode).not.toHaveBeenCalled();
    await act(async () => { blockedMark(first)!.click(); });
    expect(handle.enterNextMember).toHaveBeenCalledTimes(2);
    expect(getWorkspaceUiSnapshot().renamingId).toBeNull();
    expect(getTodoSpotlight()).toBeNull();
  });

  it('ignores the click a drag from the blocked mark ends with', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    setWorkspaceSurfaces(first, ['pane-a']);
    setTerminalActivity('pane-a', { phase: 'blocked' });
    const handle = stubHandle(first, { enterNextMember: vi.fn(() => 'pane-a') });
    await render();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      { left: 0, right: 100, width: 100, top: 0, bottom: 24, height: 24, x: 0, y: 0, toJSON: () => ({}) } as DOMRect,
    );
    Object.defineProperty(tabFor(first), 'setPointerCapture', { configurable: true, value: () => {} });
    Object.defineProperty(tabFor(first), 'releasePointerCapture', { configurable: true, value: () => {} });

    await act(async () => { blockedMark(first)!.dispatchEvent(pointer('pointerdown', { button: 0, clientX: 50, clientY: 12 })); });
    await act(async () => { window.dispatchEvent(pointer('pointermove', { clientX: 90, clientY: 12 })); });
    await act(async () => {
      window.dispatchEvent(pointer('pointerup', { clientX: 90, clientY: 12 }));
      blockedMark(first)!.click();
    });
    expect(handle.enterNextMember).not.toHaveBeenCalled();
    expect(getActiveWorkspaceId()).toBe('workspace:2');
  });

  it('renames the active tab on click, holding the chrome keyboard lease while the editor is open', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await render();
    expect(chromeKeyboardHeld()).toBe(false);

    await act(async () => {
      activateButton(first).click();
    });
    const input = container.querySelector<HTMLInputElement>(`[data-workspace-rename-for="${first}"]`)!;
    expect(chromeKeyboardHeld()).toBe(true);

    await act(async () => {
      typeInto(input, 'Deploys');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(tabNames()).toEqual(['Deploys']);
    expect(chromeKeyboardHeld()).toBe(false);
  });

  it('italicizes an auto-name until a rename changes it, and an empty rename hands it back', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await render();
    const nameSpan = () => tabFor(first).querySelector('span')!;
    const rename = async (value: string | null) => {
      await act(async () => { activateButton(first).click(); });
      const input = container.querySelector<HTMLInputElement>(`[data-workspace-rename-for="${first}"]`)!;
      await act(async () => {
        if (value !== null) typeInto(input, value);
        input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      });
    };
    expect(nameSpan().classList.contains('italic')).toBe(true);

    await rename(null); // opened and blurred: the editor submits, but nothing changed
    expect(nameSpan().classList.contains('italic')).toBe(true);

    await rename('Deploys');
    expect(tabNames()).toEqual(['Deploys']);
    expect(nameSpan().classList.contains('italic')).toBe(false);

    await rename('');
    expect(nameSpan().classList.contains('italic')).toBe(true);
  });

  it('shows the close button with one Workspace and closes an untouched one outright', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await render();
    expect(container.querySelector('[data-workspace-tab-close]')).not.toBeNull();

    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    const closed = vi.fn(async () => null);
    stubHandle('workspace:2', { closeAll: closed });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-workspace-tab-close="workspace:2"]')!.click();
    });
    expect(closed).toHaveBeenCalledWith([]);
    expect(getWorkspacesSnapshot().workspaces.map((workspace) => workspace.id)).toEqual([first]);
  });

  it('reorders on a drag past the threshold, and Escape restores the original index', async () => {
    createWorkspace({ id: 'workspace:2' });
    createWorkspace({ id: 'workspace:3' });
    await render();
    const order = () => getWorkspacesSnapshot().workspaces.map((workspace) => workspace.id);
    const first = order()[0];

    // jsdom lays nothing out; stub each tab's box so the center crossings are real.
    const boxes = new Map(order().map((id, index) => [id, { left: index * 100, width: 100 }]));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const id = this.dataset.workspaceTab;
      const box = id ? boxes.get(id) : undefined;
      const left = box?.left ?? 0;
      const width = box?.width ?? 300;
      return { left, right: left + width, width, top: 0, bottom: 24, height: 24, x: left, y: 0, toJSON: () => ({}) } as DOMRect;
    });

    await act(async () => { tabFor(first).dispatchEvent(pointer('pointerdown', { button: 0, clientX: 50, clientY: 12 })); });
    // Below the threshold: nothing moves.
    await act(async () => { window.dispatchEvent(pointer('pointermove', { clientX: 52, clientY: 12 })); });
    expect(order()[0]).toBe(first);
    // Past the second tab's center (150).
    await act(async () => { window.dispatchEvent(pointer('pointermove', { clientX: 160, clientY: 12 })); });
    expect(order()).toEqual(['workspace:2', first, 'workspace:3']);

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(order()).toEqual([first, 'workspace:2', 'workspace:3']);
  });

  it('restores before its original neighbor when the strip changes under a cancelled drag', async () => {
    createWorkspace({ id: 'workspace:2' });
    createWorkspace({ id: 'workspace:3' });
    createWorkspace({ id: 'workspace:4' });
    await render();
    const order = () => getWorkspacesSnapshot().workspaces.map((workspace) => workspace.id);
    const first = order()[0];
    const boxes = new Map(order().map((id, index) => [id, { left: index * 100, width: 100 }]));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const box = this.dataset.workspaceTab ? boxes.get(this.dataset.workspaceTab) : undefined;
      const left = box?.left ?? 0;
      const width = box?.width ?? 400;
      return { left, right: left + width, width, top: 0, bottom: 24, height: 24, x: left, y: 0, toJSON: () => ({}) } as DOMRect;
    });

    await act(async () => { tabFor('workspace:3').dispatchEvent(pointer('pointerdown', { button: 0, clientX: 250, clientY: 12 })); });
    await act(async () => { window.dispatchEvent(pointer('pointermove', { clientX: 40, clientY: 12 })); });
    expect(order()).toEqual(['workspace:3', first, 'workspace:2', 'workspace:4']);
    await act(async () => { closeWorkspace(first); });

    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(order()).toEqual(['workspace:2', 'workspace:3', 'workspace:4']);
  });

  it('never captures the pointer before the drag activates, so a plain press still activates', async () => {
    createWorkspace({ id: 'workspace:2' });
    await render();
    const first = getWorkspacesSnapshot().workspaces[0].id;
    // A captured pointer retargets the following `click` to the capture element,
    // which would swallow the activate button's own click on every tab press.
    const capture = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { configurable: true, value: capture });
    Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', { configurable: true, value: () => {} });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      { left: 0, right: 100, width: 100, top: 0, bottom: 24, height: 24, x: 0, y: 0, toJSON: () => ({}) } as DOMRect,
    );

    await act(async () => { tabFor(first).dispatchEvent(pointer('pointerdown', { button: 0, clientX: 50, clientY: 12 })); });
    await act(async () => { window.dispatchEvent(pointer('pointermove', { clientX: 52, clientY: 12 })); });
    expect(capture).not.toHaveBeenCalled();

    await act(async () => { window.dispatchEvent(pointer('pointermove', { clientX: 90, clientY: 12 })); });
    expect(capture).toHaveBeenCalled();
    await act(async () => { window.dispatchEvent(pointer('pointerup', { clientX: 90, clientY: 12 })); });
  });

  it('captures the pointer on the dragged tab, and activates on the click after the drag ends', async () => {
    createWorkspace({ id: 'workspace:2' });
    await render();
    const first = getWorkspacesSnapshot().workspaces[0].id;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      { left: 0, right: 100, width: 100, top: 0, bottom: 24, height: 24, x: 0, y: 0, toJSON: () => ({}) } as DOMRect,
    );
    // Spied on the ELEMENT, not the prototype: the capture has to land on the
    // tab, and React 19 hands the handler a native event whose `currentTarget`
    // is the root container.
    const tab = tabFor(first);
    const capture = vi.fn();
    Object.defineProperty(tab, 'setPointerCapture', { configurable: true, value: capture });
    Object.defineProperty(tab, 'releasePointerCapture', { configurable: true, value: () => {} });

    await act(async () => { tab.dispatchEvent(pointer('pointerdown', { button: 0, clientX: 50, clientY: 12 })); });
    await act(async () => { window.dispatchEvent(pointer('pointermove', { clientX: 90, clientY: 12 })); });
    expect(capture).toHaveBeenCalledTimes(1);
    // The click the release produces, in the same task, is the drag's tail and
    // must not activate…
    await act(async () => {
      window.dispatchEvent(pointer('pointerup', { clientX: 90, clientY: 12 }));
      activateButton(first).click();
    });
    expect(getActiveWorkspaceId()).toBe('workspace:2');
    // …but the latch is one-shot, so the next click (a keyboard activation, a
    // later plain click) is a real activate again.
    await act(async () => { activateButton(first).click(); });
    expect(getActiveWorkspaceId()).toBe(first);
  });

  it('lets the drag tail lapse when the capture element took the click, so a later activation still activates', async () => {
    createWorkspace({ id: 'workspace:2' });
    await render();
    const first = getWorkspacesSnapshot().workspaces[0].id;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      { left: 0, right: 100, width: 100, top: 0, bottom: 24, height: 24, x: 0, y: 0, toJSON: () => ({}) } as DOMRect,
    );
    const tab = tabFor(first);
    Object.defineProperty(tab, 'setPointerCapture', { configurable: true, value: () => {} });
    Object.defineProperty(tab, 'releasePointerCapture', { configurable: true, value: () => {} });

    await act(async () => { tab.dispatchEvent(pointer('pointerdown', { button: 0, clientX: 50, clientY: 12 })); });
    await act(async () => { window.dispatchEvent(pointer('pointermove', { clientX: 90, clientY: 12 })); });
    await act(async () => { window.dispatchEvent(pointer('pointerup', { clientX: 90, clientY: 12 })); });
    // The release's click went to the captured tab, not the button; a task later
    // a keyboard or synthetic activation is a real one.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    await act(async () => { activateButton(first).click(); });
    expect(getActiveWorkspaceId()).toBe(first);
  });

  it('renders the rename editor and close flow the command-mode keys open', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    await render();

    await act(async () => { requestWorkspaceRename(first); });
    expect(container.querySelector(`[data-workspace-rename-for="${first}"]`)).not.toBeNull();
    await act(async () => {
      container.querySelector<HTMLInputElement>(`[data-workspace-rename-for="${first}"]`)!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    const closed = vi.fn(async () => null);
    stubHandle('workspace:2', { closeAll: closed });
    await act(async () => { requestWorkspaceClose('workspace:2'); });
    expect(closed).toHaveBeenCalled();
  });

  it.each(['close', 'move'] as const)('defers the %s gate while another Workspace is being renamed', async (kind) => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    const proceed = vi.fn(async () => null);
    stubHandle('workspace:2', { closeAll: proceed });
    await render();
    await act(async () => { requestWorkspaceRename(first); });
    await act(async () => {
      requestConfirmation(kind === 'close' ? workspaceCloseConfirmation('workspace:2', 'q') : { id: 'workspace:2', char: 'q', answer: ok => { if (ok) void proceed(); } });
    });
    const input = container.querySelector<HTMLInputElement>(`[data-workspace-rename-for="${first}"]`)!;
    expect(document.body.querySelector('#kill-confirm-title')).toBeNull();
    const typing = new KeyboardEvent('keydown', { key: 'q', bubbles: true, cancelable: true });
    await act(async () => { input.dispatchEvent(typing); });
    expect(typing.defaultPrevented).toBe(false);
    expect(proceed).not.toHaveBeenCalled();
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(document.body.querySelector('#kill-confirm-title')).not.toBeNull();
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true })); });
    expect(proceed).toHaveBeenCalledOnce();
  });

  it('answers the pending confirmation no when a newer one is raised, and ignores modifiers and chords', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    stubHandle(first);
    const closed = vi.fn(async () => null);
    stubHandle('workspace:2', { closeAll: closed });
    await render();
    const proceed = vi.fn();
    const move = vi.fn((ok: boolean) => { if (ok) proceed(); });
    await act(async () => { requestConfirmation({ id: first, char: 'k', title: 'Move and lose page state?', answer: move }); });
    expect(document.body.querySelector('#kill-confirm-title')).not.toBeNull();

    // A bare modifier or a chord is never an answer, even on the gate's letter.
    await act(async () => {
      for (const key of ['Shift', 'Meta', 'Control', 'Alt']) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      }
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
    });
    expect(move).not.toHaveBeenCalled();
    expect(getWorkspaceUiSnapshot().confirmation).not.toBeNull();

    // A close raised over it answers the move no; the same letter typed at the
    // close closes and must not also move, however the two were minted.
    await act(async () => { requestConfirmation(workspaceCloseConfirmation('workspace:2', 'k')); });
    expect(move).toHaveBeenCalledExactlyOnceWith(false);
    expect(document.body.querySelector('#kill-confirm-title')?.textContent).toBe('Confirm kill workspace');
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }));
    });
    await act(async () => { await Promise.resolve(); });
    expect(closed).toHaveBeenCalledTimes(1);
    expect(proceed).not.toHaveBeenCalled();
    expect(getWorkspaceUiSnapshot().confirmation).toBeNull();
    expect(document.body.querySelector('#kill-confirm-title')).toBeNull();
  });

  it('releases the rename lease when the tab being renamed is middle-clicked closed', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    stubHandle('workspace:2', { closeAll: async () => null });
    await render();

    await act(async () => {
      activateButton('workspace:2').click();
    });
    expect(chromeKeyboardHeld()).toBe(true);
    // Removing the focused input fires no `blur`, so neither submit nor cancel
    // runs: only the close verb can put `renamingId` back.
    await act(async () => {
      tabFor('workspace:2').dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }));
    });
    await act(async () => { await Promise.resolve(); });
    expect(getWorkspacesSnapshot().workspaces.map((workspace) => workspace.id)).toEqual([first]);
    expect(getWorkspaceUiSnapshot().renamingId).toBeNull();
    expect(chromeKeyboardHeld()).toBe(false);
  });

  it('keeps the Workspace and its rename when the editor itself is middle-clicked', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    stubHandle('workspace:2', { closeAll: async () => null });
    await render();

    await act(async () => {
      activateButton('workspace:2').click();
    });
    const input = container.querySelector<HTMLInputElement>('[data-workspace-rename-for="workspace:2"]')!;
    expect(input).not.toBeNull();
    await act(async () => {
      input.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }));
    });
    await act(async () => { await Promise.resolve(); });
    expect(getWorkspacesSnapshot().workspaces.map((workspace) => workspace.id)).toEqual([first, 'workspace:2']);
    expect(getWorkspaceUiSnapshot().renamingId).toBe('workspace:2');
  });

  it('never starts a reorder from a press inside the open rename editor', async () => {
    createWorkspace({ id: 'workspace:2' });
    createWorkspace({ id: 'workspace:3' });
    await render();
    const order = () => getWorkspacesSnapshot().workspaces.map((workspace) => workspace.id);
    const first = order()[0];
    const capture = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { configurable: true, value: capture });
    Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', { configurable: true, value: () => {} });
    const boxes = new Map(order().map((id, index) => [id, { left: index * 100, width: 100 }]));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const id = this.dataset.workspaceTab;
      const box = id ? boxes.get(id) : undefined;
      const left = box?.left ?? 0;
      const width = box?.width ?? 300;
      return { left, right: left + width, width, top: 0, bottom: 24, height: 24, x: left, y: 0, toJSON: () => ({}) } as DOMRect;
    });

    await act(async () => { requestWorkspaceRename(first); });
    const input = container.querySelector<HTMLInputElement>(`[data-workspace-rename-for="${first}"]`)!;
    // A drag-select across the editor's text, well past the reorder threshold.
    await act(async () => { input.dispatchEvent(pointer('pointerdown', { button: 0, clientX: 50, clientY: 12 })); });
    await act(async () => { window.dispatchEvent(pointer('pointermove', { clientX: 160, clientY: 12 })); });
    await act(async () => { window.dispatchEvent(pointer('pointerup', { clientX: 160, clientY: 12 })); });
    expect(order()).toEqual([first, 'workspace:2', 'workspace:3']);
    expect(capture).not.toHaveBeenCalled();
    expect(getWorkspaceUiSnapshot().renamingId).toBe(first);
  });

  it('does not accept a pending confirmation during transfer and releases its keyboard lease on departure', async () => {
    createWorkspace({ id: 'workspace:2' });
    const closeAll = vi.fn(async () => null);
    stubHandle('workspace:2', { needsCloseConfirmation: () => true, closeAll });
    await render();
    await act(async () => { requestConfirmation(workspaceCloseConfirmation('workspace:2', 'q')); });
    expect(document.body.querySelector('#kill-confirm-title')?.textContent).toBe('Confirm kill workspace');
    expect(chromeKeyboardHeld()).toBe(true);
    setWorkspaceTransferPending('workspace:2', true);
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true })); });
    expect(closeAll).not.toHaveBeenCalled();
    expect(getWorkspaceUiSnapshot().confirmation?.id).toBe('workspace:2');
    // A failed transfer leaves this prompt usable; successful commit dismisses it.
    setWorkspaceTransferPending('workspace:2', false);
    await act(async () => { dismissWorkspaceUi('workspace:2'); });
    expect(document.body.querySelector('#kill-confirm-title')).toBeNull();
    expect(chromeKeyboardHeld()).toBe(false);
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true })); });
    expect(closeAll).not.toHaveBeenCalled();
  });

  it('keeps the close confirmation up through a bare Shift or Meta, as the pane kill does', async () => {
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    stubHandle('workspace:2', { needsCloseConfirmation: () => true, closeAll: async () => null });
    await render();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-workspace-tab-close="workspace:2"]')!.click();
    });
    expect(document.body.querySelector('#kill-confirm-title')).not.toBeNull();

    for (const key of ['Shift', 'Meta']) {
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      });
      expect(document.body.querySelector('#kill-confirm-title')).not.toBeNull();
    }
    // Any other key still answers.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.body.querySelector('#kill-confirm-title')).toBeNull();
    expect(getWorkspacesSnapshot().workspaces).toHaveLength(2);
  });
});

it('keeps a move refusal visible and releases the keyboard when dismissed', async () => {
  await render();
  await act(async () => setWorkspaceMoveError({ id: 'workspace:1', reason: 'Wait for the Tool browser to connect before moving this Workspace' }));
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('Wait for the Tool browser');
  expect(chromeKeyboardHeld()).toBe(true);
  // Focused, so Enter closes it and no typing reaches a terminal behind it.
  expect(document.activeElement?.textContent).toBe('[Esc] Close');
  await act(async () => {
    (document.activeElement as HTMLButtonElement).click();
  });
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(getWorkspaceUiSnapshot().moveError).toBeNull();
  expect(chromeKeyboardHeld()).toBe(false);
});

it('puts a host control right after +', async () => {
  await render(<WorkspaceStrip afterNew={<button type="button" data-host-control>Reset</button>} />);
  expect(container.querySelector('[data-workspace-new] + [data-host-control]')).not.toBeNull();
});

describe('tab tweens', () => {
  /** Each item's tweens, `+` as '+': `width A→B`, or the transform's start. */
  let tweens: Map<string, string[]>;
  /** A width tween holds its item at its first width until `settle`. */
  let held: Map<Element, number>;
  /** Every tween not yet settled or cancelled. */
  let live: Set<object>;
  const frames = installFakeFrames();
  let measure: MockInstance<HTMLElement['getBoundingClientRect']>;

  const key = (element: HTMLElement) => element.dataset.workspaceTab ?? '+';
  /** Every tween runs to its end. */
  const settle = () => { held.clear(); tweens.clear(); live.clear(); };

  beforeEach(() => {
    tweens = new Map();
    held = new Map();
    live = new Set();
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      value(this: HTMLElement, keyframes: Keyframe[]) {
        const [from, to] = keyframes;
        let tween = String(from.transform);
        if (from.width) {
          tween = `width ${from.width}→${to.width}`;
          held.set(this, parseFloat(String(from.width)));
        }
        tweens.set(key(this), [...tweens.get(key(this)) ?? [], tween]);
        const animation = {
          cancel: () => { held.delete(this); live.delete(animation); },
          get playState() { return live.has(animation) ? 'running' : 'finished'; },
        };
        live.add(animation);
        return animation;
      },
    });
    // jsdom lays nothing out. In DOM order, `+` is 20px and a tab is 20px of
    // padding, 10px a character of its name, and 20px for its `×`; the rename
    // editor's tab is the wider of its draft and the tab it kept as slack.
    const label = (name: string, close: boolean) => 20 + 10 * name.length + (close ? 20 : 0);
    const natural = (item: HTMLElement) => {
      if (item.dataset.workspaceTab === undefined) return 20;
      const slack = item.querySelector('[data-workspace-rename-slack]');
      if (slack) return Math.max(label(item.querySelector('input')!.value, false), label(slack.textContent!, !!slack.querySelector('svg')));
      return label(item.querySelector('span')!.textContent!, !!item.querySelector('[data-workspace-tab-close]'));
    };
    const width = (item: HTMLElement) => held.get(item) ?? natural(item);
    measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const items = [...container.querySelectorAll<HTMLElement>('[data-workspace-tab], [data-workspace-new]')];
      const left = items.slice(0, Math.max(0, items.indexOf(this))).reduce((sum, item) => sum + width(item), 0);
      const right = left + width(this);
      return { left, right, width: right - left, top: 0, bottom: 24, height: 24, x: left, y: 0, toJSON: () => ({}) } as DOMRect;
    });
  });

  afterEach(() => {
    delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
  });

  /** Renders the default Workspace, active and named `w1`, then `ids` named
   *  `w2`, `w3`…, and returns the default's id. */
  async function renderWith(...ids: string[]): Promise<string> {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => {
      setAutoWorkspaceName(first, 'w1');
      ids.forEach((id, index) => createWorkspace({ id, name: `w${index + 2}`, nameIsAuto: true, activate: false }));
    });
    await render();
    settle();
    return first;
  }

  it('slides the tabs a move displaces from where they were, and leaves the rest', async () => {
    const first = await renderWith('workspace:2', 'workspace:3');
    await act(async () => { moveWorkspace(first, 1); });
    expect(tweens).toEqual(new Map([[first, ['translate(-40px, 0px)']], ['workspace:2', ['translate(60px, 0px)']]]));
  });

  it('reports each frame a tab moves, and once more when it settles, to a ring tracking it', async () => {
    const first = await renderWith('workspace:2');
    const frame = vi.fn();
    const unsubscribe = subscribeStripTweenFrames(frame);
    await act(async () => { moveWorkspace(first, 1); });
    await act(async () => { frames.advance(16); });
    expect(frame).toHaveBeenCalledTimes(1);
    settle();
    await act(async () => { frames.advance(16); });
    await act(async () => { frames.advance(16); });
    expect(frame).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('tweens the × from the old active tab to the new one, leaving + where it was', async () => {
    const first = await renderWith('workspace:2');
    await act(async () => { activateButton('workspace:2').click(); });
    expect(tweens).toEqual(new Map([[first, ['width 60px→40px']], ['workspace:2', ['width 40px→60px']]]));
  });

  it('keeps the × as the rename editor\'s slack, then tweens the tab to text that outgrows it', async () => {
    const first = await renderWith('workspace:2');
    await act(async () => { requestWorkspaceRename(first); });
    expect(tweens.size).toBe(0);
    const input = tabFor(first).querySelector('input')!;
    expect(input.style.width).toBe('calc(2ch + 2px)');

    const type = async (value: string) => {
      await act(async () => {
        input.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true }));
        typeInto(input, value);
      });
      // The editor's re-render does not reach the strip: a frame plays it.
      await act(async () => { frames.advance(0); });
    };
    await type('w1xx');
    expect(input.style.width).toBe('calc(4ch + 2px)');
    expect(tweens.size).toBe(0);
    await type('w1xxx');
    expect(tweens).toEqual(new Map([[first, ['width 60px→70px']]]));
  });

  it('never measures for a change that leaves the strip as it was, and tweens nothing under reduced motion', async () => {
    const first = await renderWith('workspace:2');
    measure.mockClear();
    await act(async () => { setWorkspaceAlertDelivery(first, { pushEnabled: false }); });
    expect(measure).not.toHaveBeenCalled();

    frames.reduceMotion();
    await act(async () => { moveWorkspace(first, 1); });
    expect(tweens.size).toBe(0);
  });
});

describe('tab context menu', () => {
  const menuEl = () => document.querySelector<HTMLElement>('[role="menu"]');
  const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const itemKeys = () => items().map((item) => item.dataset.workspaceMenuItem);
  const item = (key: string) => document.querySelector<HTMLButtonElement>(`[data-workspace-menu-item="${key}"]`)!;
  const rightClick = async (id: string, init: MouseEventInit = {}) => {
    await act(async () => {
      tabFor(id).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, ...init }));
    });
  };
  // Down and up: a keyed choice acts on its release.
  const key = async (target: Element, init: KeyboardEventInit) => {
    await act(async () => { for (const type of ['keydown', 'keyup']) target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })); });
  };

  it('opens with its rows in order, holding the chrome keyboard lease', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await render();
    await rightClick(first);
    expect(menuEl()).not.toBeNull();
    // A host that never tears out has no Move to new window.
    expect(itemKeys()).toEqual(['rename', 'auto-name', 'sidebar', 'copy-id', 'first', 'hide', 'close']);
    // The reorder and hide rows keep their own keys, the numbers going to the rest.
    expect(items().map((row) => row.getAttribute('aria-keyshortcuts'))).toEqual(['1', '2', '3', '4', 'ArrowLeft', 'h', '5']);
    expect(item('first').textContent).toMatch(/\[←\]$/);
    expect(item('copy-id').textContent).toContain('workspace:1');
    expect(item('copy-id').textContent).toMatch(/\[4\]$/);
    expect(menuEl()!.querySelector('[role="separator"]')).not.toBeNull();
    expect(chromeKeyboardHeld()).toBe(true);
    expect(document.activeElement).toBe(items()[0]);

    // An outside press dismisses it and releases the keyboard.
    await act(async () => { document.body.dispatchEvent(pointer('pointerdown', { button: 0 })); });
    expect(menuEl()).toBeNull();
    expect(chromeKeyboardHeld()).toBe(false);
  });

  it('opens under its tab, left edges aligned, or right edges aligned at the window\'s right end', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2', name: 'Notes' }); });
    await render();
    // jsdom lays nothing out: a tab near the left, and another at the
    // window's right end (innerWidth 1024).
    const boxes: Record<string, { left: number; width: number }> = { [first]: { left: 100, width: 80 }, 'workspace:2': { left: 950, width: 60 } };
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const box = this.dataset.workspaceTab ? boxes[this.dataset.workspaceTab] : undefined;
      const left = box?.left ?? 0;
      const width = box?.width ?? 0;
      return { left, right: left + width, width, top: 6, bottom: 30, height: 24, x: left, y: 6, toJSON: () => ({}) } as DOMRect;
    });
    Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true });

    // The pointer's position plays no part.
    await rightClick(first, { clientX: 600, clientY: 300 });
    expect(menuEl()!.style.left).toBe('100px');
    expect(menuEl()!.style.top).toBe('34px');
    await key(menuEl()!, { key: 'Escape' });

    // 224px from 950 would run off the right: its right edge meets the tab's.
    await rightClick('workspace:2');
    expect(menuEl()!.style.left).toBe(`${950 + 60 - 224}px`);
  });

  it('reorders a tab first by arrow or hides it last by h, never past the sidebar', async () => {
    for (const n of [2, 3]) createWorkspace({ id: `workspace:${n}`, activate: false });
    const order = () => getWorkspacesSnapshot().workspaces.map((workspace) => workspace.id);
    await render();
    await rightClick('workspace:2');
    await key(menuEl()!, { key: 'h', code: 'KeyH' });
    expect(order()).toEqual(['workspace:1', 'workspace:3', 'workspace:2']);
    expect(menuEl()).toBeNull();
    // A tab not on screen hides without changing what is.
    expect(getActiveWorkspaceId()).toBe('workspace:1');

    await rightClick('workspace:2');
    expect(item('hide').getAttribute('aria-description')).toBe('Already last');
    await act(async () => { item('first').click(); });
    expect(order()).toEqual(['workspace:2', 'workspace:1', 'workspace:3']);

    await act(async () => { pinSidebar('workspace:3'); });
    await rightClick('workspace:1');
    await key(menuEl()!, { key: 'ArrowLeft', code: 'ArrowLeft' });
    expect(order()).toEqual(['workspace:3', 'workspace:1', 'workspace:2']);
    await rightClick('workspace:3');
    expect(item('first').getAttribute('aria-disabled')).toBe('true');
    expect(item('hide').getAttribute('aria-disabled')).toBe('true');
  });

  it('hides the main tab while the keyboard is in the sidebar, showing the next main tab and leaving the keyboard there', async () => {
    for (const n of [2, 3, 4]) createWorkspace({ id: `workspace:${n}`, activate: false });
    await act(async () => {
      pinSidebar('workspace:4');
      setActiveWorkspace('workspace:4');
    });
    await render();
    await rightClick('workspace:1');
    expect(item('hide').getAttribute('aria-disabled')).toBeNull();
    await key(menuEl()!, { key: 'h', code: 'KeyH' });
    expect(getWorkspacesSnapshot()).toMatchObject({ mainId: 'workspace:2', activeId: 'workspace:4' });
    expect(getWorkspacesSnapshot().workspaces.map((workspace) => workspace.id)).toEqual(['workspace:4', 'workspace:2', 'workspace:3', 'workspace:1']);
  });

  it('hides the shown tab, even when last, by showing the first main tab', async () => {
    for (const n of [2, 3]) createWorkspace({ id: `workspace:${n}`, activate: false });
    const order = () => getWorkspacesSnapshot().workspaces.map((workspace) => workspace.id);
    await render();
    await rightClick('workspace:1');
    await key(menuEl()!, { key: 'h', code: 'KeyH' });
    expect(order()).toEqual(['workspace:2', 'workspace:3', 'workspace:1']);
    expect(getActiveWorkspaceId()).toBe('workspace:2');

    await act(async () => { setActiveWorkspace('workspace:1'); });
    await rightClick('workspace:1');
    expect(item('hide').getAttribute('aria-disabled')).toBeNull();
    await act(async () => { item('hide').click(); });
    expect(getActiveWorkspaceId()).toBe('workspace:2');
  });

  it('keeps Use automatic name and Move to new window in place, disabled with a reason where they do not apply', async () => {
    const tearOut = vi.fn();
    await render(<WorkspaceStrip onMoveToNewWindow={tearOut} />);
    // Auto-named, and a window's only Workspace has nothing to stay behind.
    await rightClick(getWorkspacesSnapshot().workspaces[0].id);
    expect(itemKeys()).toEqual(['rename', 'auto-name', 'sidebar', 'copy-id', 'first', 'hide', 'new-window', 'close']);
    for (const row of ['auto-name', 'sidebar', 'first', 'hide', 'new-window']) {
      expect(item(row).getAttribute('aria-disabled')).toBe('true');
      expect(item(row).title).not.toBe('');
    }
    await act(async () => { item('new-window').click(); });
    expect(tearOut).not.toHaveBeenCalled();
    await act(async () => { document.body.dispatchEvent(pointer('pointerdown', { button: 0 })); });
    await act(async () => { createWorkspace({ id: 'workspace:2', name: 'Deploys' }); });
    await rightClick('workspace:2');
    expect(item('auto-name').getAttribute('aria-disabled')).toBeNull();
    await act(async () => { item('auto-name').click(); });
    expect(getWorkspacesSnapshot().workspaces.find((ws) => ws.id === 'workspace:2')?.nameIsAuto).toBe(true);
    expect(menuEl()).toBeNull();

    await rightClick('workspace:2');
    await act(async () => { item('new-window').click(); });
    expect(tearOut).toHaveBeenCalledExactlyOnceWith('workspace:2');
  });

  it('acts on a row\'s number at once, however it opened, and a disabled row\'s number does nothing', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    await render();
    await rightClick('workspace:2');
    // Use automatic name is inert on an auto name: the menu stays.
    await key(menuEl()!, { key: '2' });
    expect(menuEl()).not.toBeNull();
    // A modified digit is not the row's key.
    await key(menuEl()!, { key: '4', metaKey: true });
    expect(writeText).not.toHaveBeenCalled();
    await key(menuEl()!, { key: '4' });
    expect(writeText).toHaveBeenCalledWith('workspace:2');
    expect(menuEl()).toBeNull();
  });

  it('closes a Workspace through the close verb, and renames through the editor', async () => {
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    const closeAll = vi.fn(async () => null);
    stubHandle('workspace:2', { closeAll });
    await render();
    await rightClick('workspace:2');
    await act(async () => { item('rename').click(); });
    expect(getWorkspaceUiSnapshot().renamingId).toBe('workspace:2');
    expect(menuEl()).toBeNull();
    // Never over the open editor.
    await rightClick('workspace:2');
    expect(menuEl()).toBeNull();
    await act(async () => {
      container.querySelector('[data-workspace-rename-for="workspace:2"]')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    await rightClick('workspace:2');
    await act(async () => { item('close').click(); });
    await act(async () => { await Promise.resolve(); });
    expect(closeAll).toHaveBeenCalled();
  });

  it('copies the Workspace id', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    await render();
    await rightClick('workspace:2');
    await act(async () => { item('copy-id').click(); });
    expect(writeText).toHaveBeenCalledWith('workspace:2');
  });

  it('opens from Shift+F10 or the ContextMenu key, walks its rows by arrow, and Escape hands focus back to the tab', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await render();
    for (const init of [{ key: 'F10', shiftKey: true }, { key: 'ContextMenu' }]) {
      activateButton(first).focus();
      await key(activateButton(first), init);
      expect(menuEl()).not.toBeNull();
      expect(document.activeElement).toBe(items()[0]);
      await key(menuEl()!, { key: 'ArrowUp' });
      expect(document.activeElement).toBe(items().at(-1));
      await key(menuEl()!, { key: 'ArrowDown' });
      expect(document.activeElement).toBe(items()[0]);
      await key(menuEl()!, { key: 'End' });
      expect(document.activeElement).toBe(items().at(-1));
      await key(menuEl()!, { key: 'Escape' });
      expect(menuEl()).toBeNull();
      expect(document.activeElement).toBe(activateButton(first));
    }
  });

  it('never opens for a Workspace on its way to another window, and goes when its Workspace does', async () => {
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    await render();
    setWorkspaceTransferPending('workspace:2', true);
    await rightClick('workspace:2');
    expect(menuEl()).toBeNull();
    setWorkspaceTransferPending('workspace:2', false);
    await rightClick('workspace:2');
    expect(menuEl()).not.toBeNull();
    await act(async () => { dismissWorkspaceUi('workspace:2'); });
    expect(menuEl()).toBeNull();
  });

  it('never starts a reorder from a right press or a macOS Control-click', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => { createWorkspace({ id: 'workspace:2' }); });
    await render();
    const order = () => getWorkspacesSnapshot().workspaces.map((workspace) => workspace.id);
    const boxes = new Map(order().map((id, index) => [id, { left: index * 100, width: 100 }]));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const box = this.dataset.workspaceTab ? boxes.get(this.dataset.workspaceTab) : undefined;
      const left = box?.left ?? 0;
      const width = box?.width ?? 300;
      return { left, right: left + width, width, top: 0, bottom: 24, height: 24, x: left, y: 0, toJSON: () => ({}) } as DOMRect;
    });
    for (const init of [{ button: 2 }, { button: 0, ctrlKey: true }]) {
      await act(async () => { tabFor(first).dispatchEvent(pointer('pointerdown', { clientX: 50, clientY: 12, ...init })); });
      await act(async () => { window.dispatchEvent(pointer('pointermove', { clientX: 160, clientY: 12 })); });
      await act(async () => { window.dispatchEvent(pointer('pointerup', { clientX: 160, clientY: 12 })); });
      expect(order()).toEqual([first, 'workspace:2']);
    }
  });

  describe('the tab menu\'s sidebar row', () => {
    const dismiss = () => act(async () => { document.body.dispatchEvent(pointer('pointerdown', { button: 0 })); });

    it('pins from its row after Use automatic name, then offers Unpin sidebar', async () => {
      const first = getWorkspacesSnapshot().workspaces[0].id;
      await act(async () => { createWorkspace({ id: 'workspace:2', name: 'Notes' }); });
      await render();
      await rightClick('workspace:2');
      expect(item('sidebar').textContent).toContain('Pin as sidebar');
      await act(async () => { item('sidebar').click(); });
      expect(getWorkspacesSnapshot().sidebar).toEqual({ id: 'workspace:2', collapsed: false });
      // The main area showed its neighbor; the keyboard stayed in the pinned one.
      expect(getWorkspacesSnapshot().mainId).toBe(first);
      expect(getActiveWorkspaceId()).toBe('workspace:2');
      await rightClick('workspace:2');
      expect(item('sidebar').textContent).toContain('Unpin sidebar');
      await act(async () => { item('sidebar').click(); });
      expect(getWorkspacesSnapshot().sidebar).toBeNull();
      expect(getWorkspacesSnapshot().mainId).toBe('workspace:2');
      // Its menu was open beside it; the tab it leaves behind is the one tab.
      expect(tabs().map(tab => tab.dataset.workspaceTab)).toEqual(['workspace:2', first]);
    });

    it('keeps Pin and Move to new window in place, disabled with their reasons', async () => {
      const tearOut = vi.fn();
      const first = getWorkspacesSnapshot().workspaces[0].id;
      await act(async () => {
        createWorkspace({ id: 'workspace:2', name: 'Notes' });
        createWorkspace({ id: 'workspace:3' });
        pinSidebar('workspace:2');
      });
      await render(<WorkspaceStrip onMoveToNewWindow={tearOut} />);
      await rightClick(first);
      expect(item('sidebar').getAttribute('aria-disabled')).toBe('true');
      expect(item('sidebar').title).toBe('Notes is the sidebar');
      await act(async () => { item('sidebar').click(); });
      expect(getWorkspacesSnapshot().sidebar?.id).toBe('workspace:2');
      await dismiss();

      await rightClick('workspace:2');
      expect(item('new-window').getAttribute('aria-disabled')).toBe('true');
      expect(item('new-window').title).toContain('unpin it');
      await act(async () => { item('new-window').click(); });
      expect(tearOut).not.toHaveBeenCalled();
    });

    it('ends the sidebar\'s menu with its toggle in Close\'s place, the keyboard following it', async () => {
      const first = getWorkspacesSnapshot().workspaces[0].id;
      await act(async () => {
        createWorkspace({ id: 'workspace:2', name: 'Notes' });
        pinSidebar('workspace:2');
      });
      await render();
      await rightClick(first);
      const mainRows = itemKeys();
      expect(mainRows.at(-1)).toBe('close');
      await dismiss();

      await rightClick('workspace:2');
      expect(itemKeys()).toEqual([...mainRows.slice(0, -1), 'collapse']);
      expect(item('collapse').textContent).toContain('Collapse sidebar');
      // Numbered past the two reorder rows, which take arrows instead.
      await key(menuEl()!, { key: String(mainRows.length - 2) });
      expect(getWorkspacesSnapshot().sidebar).toEqual({ id: 'workspace:2', collapsed: true });
      expect(getActiveWorkspaceId()).toBe(first);

      await rightClick('workspace:2');
      expect(itemKeys()).toEqual([...mainRows.slice(0, -1), 'collapse']);
      expect(item('collapse').textContent).toContain('Expand sidebar');
      await act(async () => { item('collapse').click(); });
      expect(getWorkspacesSnapshot().sidebar).toEqual({ id: 'workspace:2', collapsed: false });
      expect(getActiveWorkspaceId()).toBe('workspace:2');
    });

    it('refuses while the Workspace transfers, and answers a pending confirmation no when it starts', async () => {
      await act(async () => { createWorkspace({ id: 'workspace:2' }); });
      await render();
      const answer = vi.fn();
      await act(async () => { requestConfirmation({ id: 'workspace:2', char: 'q', answer }); });
      setWorkspaceTransferPending('workspace:2', true);
      await act(async () => { expect(toggleSidebarPin('workspace:2')).toBe('Workspace is transferring'); });
      expect(answer).toHaveBeenCalledExactlyOnceWith(false);
      expect(getWorkspacesSnapshot().sidebar).toBeNull();
      setWorkspaceTransferPending('workspace:2', false);
    });
  });
});

describe('the sidebar tab', () => {
  const sidebar = () => getWorkspacesSnapshot().sidebar;
  const toggle = (id: string) => tabFor(id).querySelector<HTMLButtonElement>('[data-workspace-sidebar-toggle]');
  const glyph = (id: string) => toggle(id)!.querySelector('svg')!.outerHTML;
  const drawn = (weight: 'fill' | 'regular') => renderToStaticMarkup(<SidebarSimpleIcon size={11} weight={weight} aria-hidden="true" />);

  /** `workspace:1` main, `workspace:2` the expanded sidebar holding the keyboard, `workspace:3` hidden. */
  async function pinned(): Promise<string> {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    await act(async () => {
      createWorkspace({ id: 'workspace:2', activate: false });
      createWorkspace({ id: 'workspace:3', activate: false });
      pinSidebar('workspace:2');
      setActiveWorkspace('workspace:2');
    });
    await render();
    return first;
  }

  it('leads the strip outside its scroller, with its toggle where others show `×`, and both shown tabs selected', async () => {
    const first = await pinned();
    expect(tabs().map(tab => tab.dataset.workspaceTab)).toEqual(['workspace:2', first, 'workspace:3']);
    expect(tabFor('workspace:2').parentElement!.parentElement!.hasAttribute('data-workspace-strip')).toBe(true);
    expect(tabFor(first).parentElement!.hasAttribute('data-workspace-strip')).toBe(false);
    expect(tabFor('workspace:2').querySelector('[data-workspace-tab-close]')).toBeNull();
    expect(toggle('workspace:2')!.getAttribute('aria-label')).toBe('Collapse sidebar');
    // The main Workspace's tab keeps its look and `×` while the sidebar holds the keyboard.
    expect(getActiveWorkspaceId()).toBe('workspace:2');
    expect(tabs().map(tab => tab.dataset.workspaceTabShown)).toEqual(['true', 'true', 'false']);
    expect(tabFor(first).querySelector('[data-workspace-tab-close]')).not.toBeNull();
    expect(toggle(first)).toBeNull();
  });

  it('collapses and expands from its toggle, the glyph filled only while expanded, the keyboard following', async () => {
    const first = await pinned();
    expect(glyph('workspace:2')).toBe(drawn('fill'));
    await act(async () => { toggle('workspace:2')!.click(); });
    expect(sidebar()).toEqual({ id: 'workspace:2', collapsed: true });
    expect(getActiveWorkspaceId()).toBe(first);
    expect(toggle('workspace:2')!.getAttribute('aria-label')).toBe('Expand sidebar');
    expect(glyph('workspace:2')).toBe(drawn('regular'));
    expect(tabFor('workspace:2').dataset.workspaceTabShown).toBe('false');
    await act(async () => { toggle('workspace:2')!.click(); });
    expect(sidebar()).toEqual({ id: 'workspace:2', collapsed: false });
    expect(getActiveWorkspaceId()).toBe('workspace:2');
    expect(glyph('workspace:2')).toBe(drawn('fill'));
  });

  // The menu holds the anchor it opened at, which collapsing moves.
  it('closes an open tab menu when the sidebar collapses or expands', async () => {
    await pinned();
    for (const collapsed of [true, false]) {
      await act(async () => { openWorkspaceMenu({ id: 'workspace:3', keyboard: false }); });
      await act(async () => { setSidebarCollapsed(collapsed); });
      expect(getWorkspaceUiSnapshot().menu).toBeNull();
    }
  });

  it('a click on its body expands it, takes the keyboard, and only then renames', async () => {
    const first = await pinned();
    const commandMode = vi.fn();
    stubHandle('workspace:2', { enterCommandMode: commandMode });
    await act(async () => { setSidebarCollapsed(true); });
    await act(async () => { activateButton('workspace:2').click(); });
    expect(sidebar()?.collapsed).toBe(false);
    expect(getActiveWorkspaceId()).toBe('workspace:2');
    expect(commandMode).toHaveBeenCalledOnce();
    expect(getWorkspaceUiSnapshot().renamingId).toBeNull();
    // Shown without the keyboard: the click takes it rather than renaming.
    await act(async () => { setActiveWorkspace(first); });
    await act(async () => { activateButton('workspace:2').click(); });
    expect(getActiveWorkspaceId()).toBe('workspace:2');
    expect(getWorkspaceUiSnapshot().renamingId).toBeNull();
    await act(async () => { activateButton('workspace:2').click(); });
    expect(getWorkspaceUiSnapshot().renamingId).toBe('workspace:2');
  });

  it('a click on the main tab while the sidebar holds the keyboard takes it, never renaming', async () => {
    const first = await pinned();
    await act(async () => { activateButton(first).click(); });
    expect(getActiveWorkspaceId()).toBe(first);
    expect(getWorkspaceUiSnapshot().renamingId).toBeNull();
  });

  it('wears the alarm inset only while hidden, keyboard or not', async () => {
    const first = await pinned();
    setWorkspaceSurfaces('workspace:2', ['pane-s']);
    setWorkspaceSurfaces(first, ['pane-m']);
    await act(async () => {
      setTerminalActivity('pane-s', { status: 'ALERT_RINGING', episode: createAlertEpisode() });
      setTerminalActivity('pane-m', { status: 'ALERT_RINGING', episode: createAlertEpisode() });
      setActiveWorkspace(first);
    });
    // Both on screen: their panes ring for them, the keyboard in either.
    expect(tabFor('workspace:2').querySelector('[data-alert-ring-inset]')).toBeNull();
    expect(tabFor(first).querySelector('[data-alert-ring-inset]')).toBeNull();
    await act(async () => { setActiveWorkspace('workspace:2'); });
    expect(tabFor(first).querySelector('[data-alert-ring-inset]')).toBeNull();
    await act(async () => { setSidebarCollapsed(true); });
    expect(tabFor('workspace:2').querySelector('[data-alert-ring-inset]')).not.toBeNull();
  });

  it('clocks the burst on collapsing from the rings still sounding, though the keyboard was elsewhere', async () => {
    const first = await pinned();
    setWorkspaceSurfaces('workspace:2', ['pane-a', 'pane-b']);
    const now = vi.spyOn(Date, 'now').mockReturnValue(2_000);
    await act(async () => { setActiveWorkspace(first); });
    await act(async () => {
      setTerminalActivity('pane-a', { status: 'ALERT_RINGING', episode: { id: 'older', startedAt: 1_000 } });
      setTerminalActivity('pane-b', { status: 'ALERT_RINGING', episode: { id: 'newer', startedAt: 2_000 } });
    });
    await act(async () => { setTerminalActivity('pane-a', { status: 'IDLE' }); });
    now.mockReturnValue(2_100);
    await act(async () => { setSidebarCollapsed(true); });
    const inset = tabFor('workspace:2').querySelector<HTMLElement>('[data-alert-ring-inset]')!;
    expect(inset.style.animationDelay).toBe('-100ms');
  });

  it('never closes alone: a middle-click or the close verb does nothing', async () => {
    await pinned();
    const closeAll = vi.fn(async () => null);
    stubHandle('workspace:2', { closeAll });
    await act(async () => {
      tabFor('workspace:2').dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    });
    await act(async () => { requestWorkspaceClose('workspace:2'); });
    expect(closeAll).not.toHaveBeenCalled();
    expect(tabs()).toHaveLength(3);
  });

  it('never starts a drag, and no other tab is dragged before it', async () => {
    const first = await pinned();
    const order = () => getWorkspacesSnapshot().workspaces.map((workspace) => workspace.id);
    const boxes = new Map(order().map((id, index) => [id, { left: index * 100, width: 100 }]));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const box = this.dataset.workspaceTab ? boxes.get(this.dataset.workspaceTab) : undefined;
      const left = box?.left ?? 0;
      const width = box?.width ?? 300;
      return { left, right: left + width, width, top: 0, bottom: 24, height: 24, x: left, y: 0, toJSON: () => ({}) } as DOMRect;
    });
    await act(async () => { tabFor('workspace:2').dispatchEvent(pointer('pointerdown', { button: 0, clientX: 50, clientY: 12 })); });
    await act(async () => { window.dispatchEvent(pointer('pointermove', { clientX: 160, clientY: 12 })); });
    // No drag began, so none can leave the strip to tear it out.
    expect(tabFor('workspace:2').className).not.toContain('opacity-60');
    await act(async () => { window.dispatchEvent(pointer('pointerup', { clientX: 160, clientY: 12 })); });
    expect(order()).toEqual(['workspace:2', first, 'workspace:3']);

    await act(async () => { tabFor('workspace:3').dispatchEvent(pointer('pointerdown', { button: 0, clientX: 250, clientY: 12 })); });
    await act(async () => { window.dispatchEvent(pointer('pointermove', { clientX: 10, clientY: 12 })); });
    await act(async () => { window.dispatchEvent(pointer('pointermove', { clientX: 5, clientY: 12 })); });
    expect(order()[0]).toBe('workspace:2');
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  });

  // jsdom lays nothing out: these boxes stand in for the bar, the slot after
  // the traffic lights and the Window's grid at the viewport's left.
  describe('over the main column', () => {
    const SLOT_LEFT = 85;
    let grid: HTMLElement | null = null;
    const slot = () => container.querySelector<HTMLElement>('[data-workspace-strip-sidebar]')!;

    /** The Window's grid beside the strip, its sidebar column `width` wide. */
    function windowGrid(width: number): HTMLElement {
      grid = document.createElement('div');
      const wall = document.createElement('div');
      wall.dataset.workspaceWall = 'workspace:2';
      wall.style.width = `${width}px`;
      grid.appendChild(wall);
      document.body.appendChild(grid);
      return wall;
    }

    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const left = this.hasAttribute('data-workspace-strip-sidebar') ? SLOT_LEFT : 0;
        return { left, right: left + 100, width: 100, top: 0, bottom: 24, height: 24, x: left, y: 0, toJSON: () => ({}) } as DOMRect;
      });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      grid?.remove();
      grid = null;
    });

    it('starts the main tabs where the sidebar\'s box ends, over main\'s first pane', async () => {
      windowGrid(360);
      await pinned();
      // Main's panes begin where the sidebar's box ends, from where the slot begins.
      expect(slot().style.minWidth).toBe(`${360 - SLOT_LEFT}px`);
      expect(slot().contains(tabFor('workspace:2'))).toBe(true);
    });

    it('follows the column\'s own width and the window\'s resize, without rendering the strip', async () => {
      const resize = stubResizeObserver(360);
      const wall = windowGrid(360);
      await pinned();
      wall.style.width = '300px';
      act(() => resize(300));
      expect(slot().style.minWidth).toBe(`${300 - SLOT_LEFT}px`);
      wall.style.width = '320px';
      act(() => { window.dispatchEvent(new Event('resize')); });
      expect(slot().style.minWidth).toBe(`${320 - SLOT_LEFT}px`);
    });

    it('breaks the host\'s join band across the gutter between the columns while the sidebar is expanded', async () => {
      const resize = stubResizeObserver(360);
      const wall = windowGrid(360);
      const band = document.createElement('div');
      band.setAttribute('data-tab-wall-join', '');
      grid!.appendChild(band);
      // The gutter's start in the band's box, where the app ground is painted.
      const gap = () => band.style.backgroundPosition.split(', ')[1];
      await pinned();
      // From the sidebar's last pane to main's first, in the band's own box.
      expect(gap()).toBe(`${360 - 7}px 0px`);
      wall.style.width = '300px';
      act(() => resize(300));
      expect(gap()).toBe(`${300 - 7}px 0px`);
      await act(async () => { setSidebarCollapsed(true); });
      expect(band.style.backgroundPosition).toBe('');
      await act(async () => { setSidebarCollapsed(false); });
      expect(gap()).toBe(`${300 - 7}px 0px`);
      await act(async () => { unpinSidebar(); });
      expect(band.style.backgroundPosition).toBe('');
    });

    it('lets the main tabs follow the sidebar tab while it is collapsed, and realigns on expand', async () => {
      windowGrid(360);
      await pinned();
      await act(async () => { setSidebarCollapsed(true); });
      expect(slot().style.minWidth).toBe('');
      await act(async () => { setSidebarCollapsed(false); });
      expect(slot().style.minWidth).toBe(`${360 - SLOT_LEFT}px`);
    });

    it('only floors the slot, so a sidebar tab wider than its column pushes the main tabs after it', async () => {
      windowGrid(60);
      await pinned();
      // The edge lies left of the slot: no negative floor, and never a width.
      expect(slot().style.minWidth).toBe('0px');
      expect(slot().style.width).toBe('');
    });

    it('leaves the tabs following one another with no Window on the page', async () => {
      await pinned();
      expect(slot().style.minWidth).toBe('');
    });

    it('gives the host\'s gap attributes to the empty space beside the sidebar tab and after `+` alone', async () => {
      await pinned();
      await render(<WorkspaceStrip gapAttributes={{ 'data-tauri-drag-region': true }} />);
      expect(slot().getAttribute('data-tauri-drag-region')).toBe('true');
      const regions = [...container.querySelectorAll('[data-tauri-drag-region]')];
      expect(regions).toHaveLength(2);
      expect(regions[1].previousElementSibling?.querySelector('[data-workspace-new]')).not.toBeNull();
      expect(regions.some((region) => region.matches('[data-workspace-tab]'))).toBe(false);
    });
  });
});

describe('overflow', () => {
  const layOut = (room: number) => mockStripLayout(() => room);

  const hidden = () => tabs().filter((tab) => tab.hasAttribute('data-workspace-tab-overflow')).map((tab) => tab.dataset.workspaceTab);
  const more = () => container.querySelector<HTMLButtonElement>('[data-workspace-more]')!;

  beforeEach(() => {
    for (const n of [2, 3, 4, 5]) createWorkspace({ id: `workspace:${n}`, activate: false });
  });

  it('keeps every tab at its natural width and hides the ones with no room behind "N more…"', async () => {
    layOut(400);
    await render();
    // Three tabs and their gaps (318) leave room for the control (66), not a fourth.
    expect(hidden()).toEqual(['workspace:4', 'workspace:5']);
    expect(getWorkspaceUiSnapshot().overflowIds).toEqual(['workspace:4', 'workspace:5']);
    expect(more().dataset.workspaceMore).toBe('shown');
    expect(more().textContent).toBe('2 more…');
    expect(tabFor('workspace:4').hasAttribute('inert')).toBe(true);
    expect(tabs().every((tab) => tab.classList.contains('shrink-0'))).toBe(true);
  });

  it('shows nothing behind the control when every tab fits', async () => {
    layOut(600);
    await render();
    expect(hidden()).toEqual([]);
    expect(more().dataset.workspaceMore).toBe('measure');
    expect(more().getAttribute('aria-hidden')).toBe('true');
  });

  it('fits a tab by the width its tween is heading to, not the one it is leaving', async () => {
    // workspace:5 is narrowing from 100 to 40: all five fit in 500 (470), as
    // they would not at the width it shows now (530).
    Object.defineProperty(HTMLElement.prototype, 'getAnimations', {
      configurable: true,
      value(this: HTMLElement) {
        if (this.dataset.workspaceTab !== 'workspace:5') return [];
        return [{ effect: { getKeyframes: () => [{ width: '100px' }, { width: '40px' }] } }];
      },
    });
    try {
      layOut(500);
      await render();
      expect(hidden()).toEqual([]);
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations;
    }
  });

  it('swaps the shown Workspace into the last place, keeping store order', async () => {
    layOut(400);
    await render();
    await act(async () => { setActiveWorkspace('workspace:5'); });
    expect(hidden()).toEqual(['workspace:3', 'workspace:4']);
    expect(getWorkspacesSnapshot().workspaces.map((workspace) => workspace.id))
      .toEqual(['workspace:1', 'workspace:2', 'workspace:3', 'workspace:4', 'workspace:5']);
  });

  it('opens the hidden Workspaces as numbered rows, and a row activates its Workspace', async () => {
    layOut(400);
    setWorkspaceSurfaces('workspace:5', ['pane-e']);
    setTerminalActivity('pane-e', { todo: true });
    await render();
    await act(async () => { more().click(); });
    expect(getWorkspaceUiSnapshot().overflowMenu).toBe(true);
    expect(chromeKeyboardHeld()).toBe(true);
    const rows = [...document.querySelectorAll<HTMLElement>('[data-workspace-more-item]')];
    expect(rows.map((row) => row.dataset.workspaceMoreItem)).toEqual(['workspace:4', 'workspace:5']);
    expect(rows[1].textContent).toContain('TODO');

    await act(async () => { rows[1].click(); });
    expect(getActiveWorkspaceId()).toBe('workspace:5');
    expect(getWorkspaceUiSnapshot().overflowMenu).toBe(false);
    expect(hidden()).toEqual(['workspace:3', 'workspace:4']);
  });

  it('wears what the hidden Workspaces owe together', async () => {
    layOut(400);
    setWorkspaceSurfaces('workspace:4', ['pane-d']);
    setWorkspaceSurfaces('workspace:5', ['pane-e']);
    setTerminalActivity('pane-d', { status: 'ALERT_RINGING', episode: createAlertEpisode() });
    setTerminalActivity('pane-e', { todo: true });
    await render();
    expect(more().querySelector('[data-alert-ring-inset]')).not.toBeNull();
    expect(more().querySelector('.todo-pill-shell')).not.toBeNull();
    expect(more().getAttribute('aria-label')).toBe('2 more workspaces, 2 needing attention');

    await act(async () => { setTerminalActivity('pane-e', { phase: 'blocked' }); });
    expect(more().querySelector('[role="img"]')?.getAttribute('aria-label')).toBe(programPhaseLabel('blocked'));
    // The blocked mark has the TODO pill's place, as on a tab.
    expect(more().querySelector('.todo-pill-shell')).toBeNull();
  });

  it('closes the dropdown and shows nothing once every tab fits again', async () => {
    layOut(400);
    await render();
    await act(async () => { more().click(); });
    await act(async () => {
      closeWorkspace('workspace:5');
      closeWorkspace('workspace:4');
    });
    expect(getWorkspaceUiSnapshot()).toMatchObject({ overflowIds: [], overflowMenu: false });
    expect(document.querySelector('[data-workspace-more-menu]')).toBeNull();
  });
});
