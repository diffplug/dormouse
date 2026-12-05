/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { handlePaneShortcuts } from './handle-pane-shortcuts';
import { useWallKeyboard } from '../use-wall-keyboard';
import type { WallKeyboardCtx } from './types';
import { registerStubScreen, stubBrowserTabs } from '../wall-test-utils';
import type { BrowserTabs } from '../browser-tabs';

const terminalRegistryMocks = vi.hoisted(() => ({
  acknowledgeSession: vi.fn(),
  dismissSessionAlert: vi.fn(),
  toggleSessionTodo: vi.fn(),
}));

vi.mock('../../../lib/terminal-registry', () => terminalRegistryMocks);

vi.mock('./handle-mouse-selection-keys', () => ({ handleMouseSelectionKeys: () => false }));

// jsdom here ships no `CSS` global; the header lookup escapes ids via CSS.escape.
globalThis.CSS ??= {
  escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`),
} as unknown as typeof CSS;

function makeNav(overrides: Partial<WallKeyboardCtx['nav']> = {}): WallKeyboardCtx['nav'] {
  return {
    findInDirection: () => null,
    paneParams: () => undefined,
    hasPane: () => false,
    panes: () => [],
    ...overrides,
  };
}

function makeCtx(overrides: Partial<WallKeyboardCtx> = {}): WallKeyboardCtx {
  return {
    nav: makeNav(),
    activeRef: { current: true },
    swapWithNeighbor: vi.fn(),
    modeRef: { current: 'command' },
    selectedIdRef: { current: 'pane-a' },
    selectedTypeRef: { current: 'pane' },
    doorsRef: { current: [{ id: 'pane-a' }] },
    dialogKeyboardActiveRef: { current: false },
    strayKeyRef: { current: null },
    raiseStrayKey: vi.fn(),
    wallActionsRef: {
      current: {
        onSplitH: vi.fn(),
        onSplitV: vi.fn(),
        onZoom: vi.fn(),
      },
    },
    handleReattachRef: { current: vi.fn() },
    selectPane: vi.fn(),
    enterPassthrough: vi.fn(),
    openTerminalContext: vi.fn(),
    requestKill: vi.fn(),
    reopenClosed: vi.fn(),
    pressInterrupt: vi.fn(),
    clearInterrupt: vi.fn(),
    setRenamingPaneId: vi.fn(),
    fireEvent: vi.fn(),
    ...overrides,
  } as unknown as WallKeyboardCtx;
}

function keydown(key: string): KeyboardEvent {
  return new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
}

function keydownMeta(key: string): KeyboardEvent {
  return new KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true });
}

describe('handlePaneShortcuts modifiers and kill', () => {

  it.each(['metaKey', 'ctrlKey', 'altKey'] as const)('leaves %s chords out of bare pane actions', modifier => {
    for (const key of ['x', 't', '-', 'Enter', ',']) {
      const ctx = makeCtx();
      const event = new KeyboardEvent('keydown', { key, [modifier]: true, cancelable: true });
      expect(handlePaneShortcuts(event, ctx, { current: null }), key).toBe(false);
      expect(event.defaultPrevented, key).toBe(false);
      expect(ctx.requestKill).not.toHaveBeenCalled();
      expect(ctx.enterPassthrough).not.toHaveBeenCalled();
      expect(ctx.setRenamingPaneId).not.toHaveBeenCalled();
      expect(ctx.wallActionsRef.current.onSplitV).not.toHaveBeenCalled();
    }
  });

  it.each([
    ['|', { altKey: true }],
    ['|', { ctrlKey: true, altKey: true }],
    ['%', { altKey: true }],
    ['"', { ctrlKey: true, altKey: true }],
  ] as const)('accepts the printed split character %s through Option or AltGr', (key, modifiers) => {
    const ctx = makeCtx();
    const event = new KeyboardEvent('keydown', { key, ...modifiers, cancelable: true });
    expect(handlePaneShortcuts(event, ctx, { current: null })).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect(key === '"' ? ctx.wallActionsRef.current.onSplitV : ctx.wallActionsRef.current.onSplitH)
      .toHaveBeenCalledWith('pane-a', 'keyboard');
  });

  it('does not turn a Command chord into a printed symbol binding', () => {
    const ctx = makeCtx();
    const event = new KeyboardEvent('keydown', { key: '|', metaKey: true, altKey: true, cancelable: true });
    expect(handlePaneShortcuts(event, ctx, { current: null })).toBe(false);
    expect(event.defaultPrevented).toBe(false);
  });

  beforeEach(() => vi.clearAllMocks());

  it.each(['x', 'k'])('hands the %s gesture to the Wall kill request', (key) => {
    const ctx = makeCtx();
    const event = keydown(key);

    expect(handlePaneShortcuts(event, ctx, { current: null })).toBe(true);

    expect(ctx.requestKill).toHaveBeenCalledWith('pane-a');
    expect(event.defaultPrevented).toBe(true);
  });

  it('takes a capital letter under Caps Lock as its verb, but leaves Shift+letter unbound', () => {
    const ctx = makeCtx();
    const capsLock = new KeyboardEvent('keydown', { key: 'K', modifierCapsLock: true, cancelable: true } as KeyboardEventInit);
    expect(handlePaneShortcuts(capsLock, ctx, { current: null })).toBe(true);
    expect(ctx.requestKill).toHaveBeenCalledWith('pane-a');

    vi.mocked(ctx.requestKill).mockClear();
    const shifted = new KeyboardEvent('keydown', { key: 'K', shiftKey: true, cancelable: true });
    expect(handlePaneShortcuts(shifted, ctx, { current: null })).toBe(false);
    const both = new KeyboardEvent('keydown', { key: 'K', shiftKey: true, modifierCapsLock: true, cancelable: true } as KeyboardEventInit);
    expect(handlePaneShortcuts(both, ctx, { current: null })).toBe(false);
    expect(ctx.requestKill).not.toHaveBeenCalled();
  });
});

describe('handlePaneShortcuts reopen', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(['pane', 'door', 'workspace'] as const)('reopens on `u` with a %s selected', (selectedType) => {
    const ctx = makeCtx({ selectedTypeRef: { current: selectedType } });
    const event = keydown('u');
    expect(handlePaneShortcuts(event, ctx, { current: null })).toBe(true);
    expect(ctx.reopenClosed).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves a chorded `u` alone', () => {
    const ctx = makeCtx();
    handlePaneShortcuts(keydownMeta('u'), ctx, { current: null });
    expect(ctx.reopenClosed).not.toHaveBeenCalled();
  });
});

/** Entering passthrough is a human gesture; `d` only reattaches
 *  (`docs/specs/alert.md` -> Engagement). */
describe('handlePaneShortcuts acknowledgement', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(['pane', 'door'] as const)('acknowledges the Session Enter takes a %s into', (selectedType) => {
    const ctx = makeCtx({ selectedTypeRef: { current: selectedType } });
    expect(handlePaneShortcuts(keydown('Enter'), ctx, { current: null })).toBe(true);
    expect(terminalRegistryMocks.acknowledgeSession.mock.calls).toEqual([['pane-a']]);
  });

  it('acknowledges nothing for `d` bringing a Door back in command mode', () => {
    const ctx = makeCtx({ selectedTypeRef: { current: 'door' } });
    expect(handlePaneShortcuts(keydown('d'), ctx, { current: null })).toBe(true);
    expect(ctx.handleReattachRef.current).toHaveBeenCalledWith(expect.objectContaining({ id: 'pane-a' }), { enterPassthrough: false });
    expect(terminalRegistryMocks.acknowledgeSession).not.toHaveBeenCalled();
  });
});

describe('comma rename eligibility', () => {
  beforeEach(() => vi.clearAllMocks());

  it('opens the terminal pane title editor', () => {
    const ctx = makeCtx();
    expect(handlePaneShortcuts(keydown(','), ctx, { current: null })).toBe(true);
    expect(ctx.setRenamingPaneId).toHaveBeenCalledWith('pane-a');
  });

  it.each([
    { name: 'terminal Door', selectedType: 'door', params: {} },
    { name: 'browser pane', selectedType: 'pane', params: { surfaceType: 'browser' } },
    { name: 'render-mode browser pane', selectedType: 'pane', params: { renderMode: 'iframe' } },
  ] as const)('keeps command dispatch live after comma on a $name', async ({ selectedType, params }) => {
    const renamingRef = { current: null as string | null };
    const ctx = makeCtx({
      selectedTypeRef: { current: selectedType },
      nav: makeNav({ paneParams: () => params }),
      renamingRef,
      confirmKillRef: { current: null },
      setRenamingPaneId: vi.fn((id) => { renamingRef.current = id as string; }),
    });
    function Harness() {
      useWallKeyboard(ctx);
      return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(createElement(Harness)));
    try {
      const comma = keydown(',');
      window.dispatchEvent(comma);
      expect(comma.defaultPrevented).toBe(true);
      expect(ctx.setRenamingPaneId).not.toHaveBeenCalled();

      window.dispatchEvent(keydown('Enter'));
      if (selectedType === 'door') {
        expect(ctx.handleReattachRef.current).toHaveBeenCalled();
      } else {
        expect(ctx.enterPassthrough).toHaveBeenCalledWith('pane-a');
      }
    } finally {
      await act(async () => root.unmount());
    }
  });
});

describe('handlePaneShortcuts Cmd-Arrow swap (nav seam)', () => {
  it.each(['metaKey', 'ctrlKey'] as const)('does not swap a selected Door through a stale breadcrumb (%s)', (modifier) => {
    const ctx = makeCtx({
      selectedTypeRef: { current: 'door' },
      nav: makeNav({ hasPane: () => true }),
    });
    const event = new KeyboardEvent('keydown', {
      key: 'ArrowLeft', [modifier]: true, bubbles: true, cancelable: true,
    });
    const history = { current: { direction: 'ArrowRight' as const, fromId: 'pane-b', at: 'pane-a' } };

    expect(handlePaneShortcuts(event, ctx, history)).toBe(true);

    expect(event.defaultPrevented).toBe(true);
    expect(ctx.swapWithNeighbor).not.toHaveBeenCalled();
    expect(ctx.selectPane).not.toHaveBeenCalled();
    expect(ctx.fireEvent).not.toHaveBeenCalled();
  });

  beforeEach(() => vi.clearAllMocks());

  it('swaps with the nav-resolved neighbor, fires move, and keeps selection on the moved pane', () => {
    const ctx = makeCtx({
      nav: makeNav({ findInDirection: (_id, dir) => (dir === 'ArrowRight' ? 'pane-b' : null) }),
    });
    const navHistory = { current: null };

    expect(handlePaneShortcuts(keydownMeta('ArrowRight'), ctx, navHistory)).toBe(true);

    expect(ctx.swapWithNeighbor).toHaveBeenCalledWith('pane-a', 'pane-b');
    expect(ctx.fireEvent).toHaveBeenCalledWith({ type: 'move', fromId: 'pane-a', toId: 'pane-b' });
    expect(ctx.selectPane).toHaveBeenCalledWith('pane-a');
    // Selection stayed on pane-a, so the breadcrumb must record the swap
    // partner — recording pane-a would make the backtrack a self-swap no-op.
    expect(navHistory.current).toEqual({ direction: 'ArrowRight', fromId: 'pane-b', at: 'pane-a' });
  });

  it('backtracks: the opposite Cmd-Arrow swaps back with the pane now in the old slot', () => {
    const ctx = makeCtx({
      nav: makeNav({
        // Spatial nav only resolves the first swap; the backtrack must come
        // from the breadcrumb, not findInDirection.
        findInDirection: (_id, dir) => (dir === 'ArrowRight' ? 'pane-b' : null),
        hasPane: (id) => id === 'pane-b',
      }),
    });
    const navHistory = { current: null };

    expect(handlePaneShortcuts(keydownMeta('ArrowRight'), ctx, navHistory)).toBe(true);
    expect(handlePaneShortcuts(keydownMeta('ArrowLeft'), ctx, navHistory)).toBe(true);

    expect(ctx.swapWithNeighbor).toHaveBeenNthCalledWith(2, 'pane-a', 'pane-b');
    expect(ctx.fireEvent).toHaveBeenNthCalledWith(2, { type: 'move', fromId: 'pane-a', toId: 'pane-b' });
  });

  it('ignores a breadcrumb left on another pane and swaps with the spatial neighbor', () => {
    const ctx = makeCtx({
      nav: makeNav({ findInDirection: (id, dir) => (id === 'pane-c' && dir === 'ArrowUp' ? 'pane-d' : null), hasPane: () => true }),
    });
    const navHistory = { current: null };
    expect(handlePaneShortcuts(keydownMeta('ArrowDown'), makeCtx({
      nav: makeNav({ findInDirection: () => 'pane-b', hasPane: () => true }),
    }), navHistory)).toBe(true);
    // A click moved the selection away from where that swap left it.
    ctx.selectedIdRef.current = 'pane-c';

    expect(handlePaneShortcuts(keydownMeta('ArrowUp'), ctx, navHistory)).toBe(true);

    expect(ctx.swapWithNeighbor).toHaveBeenCalledWith('pane-c', 'pane-d');
  });

  it('does nothing when nav finds no neighbor in that direction', () => {
    const ctx = makeCtx({ nav: makeNav({ findInDirection: () => null }) });

    expect(handlePaneShortcuts(keydownMeta('ArrowLeft'), ctx, { current: null })).toBe(true);

    expect(ctx.swapWithNeighbor).not.toHaveBeenCalled();
    expect(ctx.selectPane).not.toHaveBeenCalled();
  });
});

describe('handlePaneShortcuts header context menu', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => { document.body.innerHTML = ''; });

  function makeHeaderEl(id: string): HTMLElement {
    const el = document.createElement('div');
    el.setAttribute('data-pane-header-for', id);
    el.getBoundingClientRect = () => ({ left: 10, bottom: 30, top: 0, right: 100, width: 90, height: 30, x: 10, y: 0, toJSON: () => ({}) });
    document.body.appendChild(el);
    return el;
  }

  it.each([['?', 'properties'], ['!', 'aux']] as const)('`%s` opens the context on %s from the selected pane header\'s bottom-left corner', (key, mode) => {
    makeHeaderEl('pane-a');
    const ctx = makeCtx();

    expect(handlePaneShortcuts(keydown(key), ctx, { current: null })).toBe(true);

    expect(ctx.openTerminalContext).toHaveBeenCalledWith('pane-a', { origin: { x: 10, y: 30 }, mode });
  });

  it('`a` dismisses the ring and opens the properties', () => {
    makeHeaderEl('pane-a');
    const ctx = makeCtx();

    expect(handlePaneShortcuts(keydown('a'), ctx, { current: null })).toBe(true);

    expect(terminalRegistryMocks.dismissSessionAlert).toHaveBeenCalledWith('pane-a');
    expect(ctx.openTerminalContext).toHaveBeenCalledWith('pane-a', { origin: { x: 10, y: 30 }, mode: 'properties' });
  });

  it('no longer binds `>`', () => {
    makeHeaderEl('pane-a');
    const ctx = makeCtx();
    expect(handlePaneShortcuts(keydown('>'), ctx, { current: null })).toBe(false);
    expect(ctx.openTerminalContext).not.toHaveBeenCalled();
  });

  it('consumes `?` without throwing when no header element matches', () => {
    const ctx = makeCtx();
    expect(document.querySelector('[data-pane-header-for="pane-a"]')).toBeNull();
    expect(() => handlePaneShortcuts(keydown('?'), ctx, { current: null })).not.toThrow();
    expect(handlePaneShortcuts(keydown('?'), ctx, { current: null })).toBe(true);
  });

  it('does nothing when a door is selected', () => {
    makeHeaderEl('pane-a');
    const ctx = makeCtx({ selectedTypeRef: { current: 'door' } });

    expect(handlePaneShortcuts(keydown('!'), ctx, { current: null })).toBe(false);
    expect(ctx.openTerminalContext).not.toHaveBeenCalled();
  });
});

/** `docs/specs/dor-browser.md` → "Tabs": `]` / `[` / `n` drive the selected
 *  browser pane's tabs, and a pane without tabs consumes them. */
describe('handlePaneShortcuts browser tabs', () => {
  let dispose: (() => void) | undefined;
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => { dispose?.(); dispose = undefined; });
  const withTabs = <T extends BrowserTabs>(tabs: T): T => {
    dispose = registerStubScreen('pane-a', { tabs }).dispose;
    return tabs;
  };
  const consumed = (ctx: WallKeyboardCtx) => {
    for (const key of [']', '[', 'n']) {
      const event = keydown(key);
      expect(handlePaneShortcuts(event, ctx, { current: null })).toBe(true);
      expect(event.defaultPrevented).toBe(true);
    }
  };

  it('steps to the next and previous tab with ] and [, staying in command mode', () => {
    const tabs = withTabs(stubBrowserTabs(3));
    const ctx = makeCtx();
    for (const key of [']', ']', '[']) {
      const event = keydown(key);
      expect(handlePaneShortcuts(event, ctx, { current: null })).toBe(true);
      expect(event.defaultPrevented).toBe(true);
    }
    expect(tabs.select.mock.calls).toEqual([['t2'], ['t2'], ['t3']]);
    expect(ctx.enterPassthrough).not.toHaveBeenCalled();
  });

  it('opens a tab with n in passthrough, as entering by keyboard acknowledges', () => {
    const tabs = withTabs(stubBrowserTabs());
    const ctx = makeCtx();
    expect(handlePaneShortcuts(keydown('n'), ctx, { current: null })).toBe(true);
    expect(ctx.enterPassthrough).toHaveBeenCalledExactlyOnceWith('pane-a');
    expect(tabs.open).toHaveBeenCalledOnce();
    expect(terminalRegistryMocks.acknowledgeSession.mock.calls).toEqual([['pane-a']]);
  });

  it('takes [ and ] printed with Option or AltGr', () => {
    const tabs = withTabs(stubBrowserTabs(3));
    const ctx = makeCtx();
    handlePaneShortcuts(new KeyboardEvent('keydown', { key: ']', altKey: true, cancelable: true }), ctx, { current: null });
    handlePaneShortcuts(new KeyboardEvent('keydown', { key: '[', altKey: true, ctrlKey: true, cancelable: true }), ctx, { current: null });
    expect(tabs.select.mock.calls).toEqual([['t2'], ['t3']]);
  });

  it('consumes them on a pane without tabs, doing nothing', () => {
    dispose = registerStubScreen('pane-a').dispose;
    const ctx = makeCtx();
    consumed(ctx);
    expect(ctx.enterPassthrough).not.toHaveBeenCalled();
  });

  it('consumes them on a terminal pane, doing nothing', () => {
    const ctx = makeCtx();
    consumed(ctx);
    expect(ctx.enterPassthrough).not.toHaveBeenCalled();
    expect(terminalRegistryMocks.acknowledgeSession).not.toHaveBeenCalled();
  });

  it('consumes them on a Door, even one whose Surface has tabs', () => {
    const tabs = withTabs(stubBrowserTabs(3));
    const ctx = makeCtx({ selectedTypeRef: { current: 'door' } });
    consumed(ctx);
    expect(ctx.enterPassthrough).not.toHaveBeenCalled();
    expect(tabs.open).not.toHaveBeenCalled();
    expect(tabs.select).not.toHaveBeenCalled();
  });

  it('consumes n on a pane that offers no new tab (a Tool), staying in command mode', () => {
    const { open: _open, ...tool } = stubBrowserTabs(3);
    withTabs({ ...tool, chords: false });
    const ctx = makeCtx();
    expect(handlePaneShortcuts(keydown('n'), ctx, { current: null })).toBe(true);
    expect(ctx.enterPassthrough).not.toHaveBeenCalled();
    expect(terminalRegistryMocks.acknowledgeSession).not.toHaveBeenCalled();
  });
});
