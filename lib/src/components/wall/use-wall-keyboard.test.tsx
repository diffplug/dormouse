/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useWallKeyboard } from './use-wall-keyboard';
import type { WallKeyboardCtx } from './keyboard/types';
import { getLeaderGesture } from '../../lib/command-mode-gesture';
import { createDialogKeyboardCoordinator, DialogKeyboardContext, WorkspaceShownContext } from './wall-context';
import { paneWebviewsOccluded } from '../../lib/pane-webview-occlusion';
import { useTabSwapGate } from './TabStrip';
import { ModalChoiceButton, ModalFrame } from '../design';
import { useDialogKeyboardOwner } from './wall-context';
import { ensureResizeObserver } from './wall-test-utils';
import { createWorkspace, getWorkspacesSnapshot, pinSidebar, resetWorkspaces } from '../../lib/workspace-store';

vi.mock('./keyboard/handle-editable-clipboard', () => ({ handleEditableClipboard: () => false }));

const copyEditor = vi.hoisted(() => ({ open: true, seen: [] as Array<{ id?: string | null; mode: string }> }));

// Stands in for the copy editor taking Ctrl+C while it is open.
vi.mock('./keyboard/handle-mouse-selection-keys', () => ({
  handleMouseSelectionKeys: (e: KeyboardEvent, ctx: WallKeyboardCtx) => {
    copyEditor.seen.push({ id: ctx.selectedIdRef?.current, mode: ctx.modeRef.current });
    if (!(copyEditor.open && e.ctrlKey && e.key === 'c')) return false;
    e.preventDefault();
    e.stopImmediatePropagation();
    return true;
  },
}));

function makeCtx(): WallKeyboardCtx {
  return {
    activeRef: { current: true },
    modeRef: { current: 'passthrough' },
    clearInterrupt: () => {},
  } as unknown as WallKeyboardCtx;
}

describe('useWallKeyboard keyup', () => {
  let root: Root;
  let xterm: HTMLTextAreaElement;
  let released: string[];
  let received: string[];

  beforeEach(async () => {
    copyEditor.open = true;
    xterm = document.createElement('textarea');
    xterm.className = 'xterm-helper-textarea';
    document.body.appendChild(xterm);
    released = [];
    received = [];
    xterm.addEventListener('keyup', (e) => released.push(e.code));
    xterm.addEventListener('keydown', (e) => received.push(e.code));
    function Harness() {
      useWallKeyboard(makeCtx());
      return null;
    }
    root = createRoot(document.createElement('div'));
    await act(async () => root.render(createElement(Harness)));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    xterm.remove();
  });

  const press = (type: 'keydown' | 'keyup', key: string, code: string, ctrlKey = false, repeat = false) =>
    xterm.dispatchEvent(new KeyboardEvent(type, { key, code, ctrlKey, repeat, bubbles: true, cancelable: true }));

  // The key that answered the Wall can move focus into the terminal (Enter
  // entering passthrough, a copy closing its editor); its held repeats must not
  // follow it there.
  it('keeps the auto-repeat of a consumed key from the terminal', () => {
    press('keydown', 'c', 'KeyC', true);
    copyEditor.open = false;
    expect(press('keydown', 'c', 'KeyC', true, true)).toBe(false);
    press('keyup', 'c', 'KeyC', true);
    press('keydown', 'c', 'KeyC', true);
    expect(received).toEqual(['KeyC']);
  });

  // Under win32-input-mode xterm reports the release to the program: a consumed
  // Ctrl+C would arrive as a lone key-up, and as user input close the editor.
  it('keeps the release of a consumed key from the terminal', () => {
    press('keydown', 'c', 'KeyC', true);
    press('keyup', 'c', 'KeyC', true);
    expect(released).toEqual([]);
  });

  it('passes the release of a key the terminal received', () => {
    press('keydown', 'c', 'KeyC', true);
    press('keyup', 'c', 'KeyC', true);
    press('keydown', 'c', 'KeyC');
    press('keyup', 'c', 'KeyC');
    press('keydown', 'x', 'KeyX');
    press('keyup', 'x', 'KeyX');
    expect(released).toEqual(['KeyC', 'KeyX']);
  });

  // Firefox on Windows and Linux opens its menu bar on an uncancelled bare Alt release.
  it("cancels a gesture key's release but still passes it to the terminal", () => {
    const { first } = getLeaderGesture();
    press('keydown', 'Alt', first);
    expect(press('keyup', 'Alt', first)).toBe(false);
    press('keydown', 'x', 'KeyX');
    expect(press('keyup', 'x', 'KeyX')).toBe(true);
    expect(released).toEqual([first, 'KeyX']);
  });

  // Off macOS, while a sidebar is pinned; the passthrough gate comes later.
  it('keeps the sidebar chord and its release from a passthrough terminal', () => {
    createWorkspace({ id: 'workspace:2', name: 'docs', activate: false });
    pinSidebar('workspace:2');
    try {
      press('keydown', 'b', 'KeyB', true);
      press('keyup', 'b', 'KeyB', true);
      expect(getWorkspacesSnapshot().sidebar?.collapsed).toBe(true);
      expect([received, released]).toEqual([[], []]);
    } finally {
      resetWorkspaces();
    }
  });
});

describe('useWallKeyboard inside the terminal context', () => {
  // The aux terminal's copy editor owns its keys however the context was opened:
  // `a` leaves the Wall in command mode, a right-click enters passthrough.
  it('hands keys from the aux terminal to its selection as passthrough input', async () => {
    const context = document.createElement('div');
    context.setAttribute('data-terminal-context', '');
    context.innerHTML = '<div data-aux-terminal="aux-1"><textarea></textarea></div>';
    document.body.appendChild(context);
    function Harness() {
      useWallKeyboard({ ...makeCtx(), modeRef: { current: 'command' }, selectedIdRef: { current: 'surface:a' } } as unknown as WallKeyboardCtx);
      return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(createElement(Harness)));
    try {
      copyEditor.seen = [];
      context.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
      expect(copyEditor.seen).toEqual([{ id: 'aux-1', mode: 'passthrough' }]);
    } finally {
      await act(async () => root.unmount());
      context.remove();
    }
  });
});

describe('useWallKeyboard with the tab swap confirm', () => {
  // The confirm appears in command mode after a render swap chosen by key, so
  // its answer passes through the Wall's dispatch first.
  it('lets the confirm answer its own key in command mode', async () => {
    ensureResizeObserver();
    const raiseStrayKey = vi.fn();
    const swapped = vi.fn();
    const dialogKeyboardActiveRef = { current: false };
    const acquire = createDialogKeyboardCoordinator(dialogKeyboardActiveRef);
    let gate!: ReturnType<typeof useTabSwapGate>['gate'];
    function Gate() {
      const swap = useTabSwapGate(3);
      gate = swap.gate;
      return swap.overlay;
    }
    function Harness() {
      useWallKeyboard({
        ...makeCtx(),
        modeRef: { current: 'command' },
        selectedIdRef: { current: 'surface:browser' },
        selectedTypeRef: { current: 'pane' },
        doorsRef: { current: [] },
        confirmKillRef: { current: null },
        strayKeyRef: { current: null },
        renamingRef: { current: null },
        dialogKeyboardActiveRef,
        raiseStrayKey,
      } as unknown as WallKeyboardCtx);
      return createElement(DialogKeyboardContext.Provider, { value: acquire }, createElement(Gate));
    }
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    await act(async () => root.render(createElement(Harness)));
    try {
      act(() => gate('iframe', swapped));
      expect(document.activeElement?.textContent).toBe('[1] Continue and close 2 other tabs');
      act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true, cancelable: true })); });
      expect(raiseStrayKey).not.toHaveBeenCalled();
      expect(swapped).toHaveBeenCalledOnce();
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  // The real order of window listeners: the key press's and the choice record's,
  // added as focus-step.ts and design.tsx load, then the Wall's, added as it
  // mounts, then the dialog's, added as it opens.
  it("keeps a held choice key's repeats from the Wall, and closes its dialog on the release", async () => {
    ensureResizeObserver();
    const raiseStrayKey = vi.fn();
    const dialogKeyboardActiveRef = { current: false };
    const acquire = createDialogKeyboardCoordinator(dialogKeyboardActiveRef);
    let setOpen!: (open: boolean) => void;
    function Dialog() {
      useDialogKeyboardOwner(true);
      return createElement(ModalFrame, { titleId: 't' }, createElement('h2', { id: 't' }, 'T'),
        createElement(ModalChoiceButton, { choiceKey: '1', onClick: () => setOpen(false) }, 'One'));
    }
    function Harness() {
      const [open, setOpenState] = useState(false);
      setOpen = setOpenState;
      useWallKeyboard({
        ...makeCtx(),
        modeRef: { current: 'command' },
        selectedIdRef: { current: 'surface:a' },
        selectedTypeRef: { current: 'pane' },
        doorsRef: { current: [] },
        confirmKillRef: { current: null },
        strayKeyRef: { current: null },
        renamingRef: { current: null },
        dialogKeyboardActiveRef,
        raiseStrayKey,
      } as unknown as WallKeyboardCtx);
      return createElement(DialogKeyboardContext.Provider, { value: acquire }, open ? createElement(Dialog) : null);
    }
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    await act(async () => root.render(createElement(Harness)));
    act(() => setOpen(true));
    const press = (repeat: boolean) => act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '1', code: 'Digit1', repeat, bubbles: true, cancelable: true })); });
    try {
      press(false);
      press(true);
      press(true);
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
      act(() => { document.body.dispatchEvent(new KeyboardEvent('keyup', { key: '1', code: 'Digit1', bubbles: true, cancelable: true })); });
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(dialogKeyboardActiveRef.current).toBe(false);
      expect(raiseStrayKey).not.toHaveBeenCalled();
      // A fresh press is the Wall's again.
      press(false);
      expect(raiseStrayKey).toHaveBeenCalledOnce();
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  /** The confirm over one pane, and another pane's terminal, inside `inert` when given. */
  async function mountConfirm(inert = false) {
    ensureResizeObserver();
    const swapped = vi.fn();
    const leased = { current: false };
    const acquire = createDialogKeyboardCoordinator(leased);
    let gate!: ReturnType<typeof useTabSwapGate>['gate'];
    function Gate() {
      const swap = useTabSwapGate(3);
      gate = swap.gate;
      return createElement('div', { inert: inert || undefined },
        createElement('div', { className: 'relative', tabIndex: -1, 'data-pane': '' }, swap.overlay),
        createElement('textarea', { className: 'xterm-helper-textarea' }));
    }
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    await act(async () => root.render(createElement(WorkspaceShownContext.Provider, { value: !inert },
      createElement(DialogKeyboardContext.Provider, { value: acquire }, createElement(Gate)))));
    act(() => gate('iframe', swapped));
    const press = (target: Element, key: string) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      act(() => target.dispatchEvent(event));
      return event.defaultPrevented;
    };
    return {
      swapped, leased, press,
      dialog: () => document.querySelector('[role="dialog"]'),
      pane: () => host.querySelector('[data-pane]'),
      xterm: host.querySelector('textarea')!,
      unmount: async () => { await act(async () => root.unmount()); host.remove(); },
    };
  }

  // Another pane in the Workspace stays clickable while the confirm is up.
  it('answers only keys typed into it, and holds the lease only while it has the focus', async () => {
    const confirm = await mountConfirm();
    try {
      expect(confirm.leased.current).toBe(true);
      expect(paneWebviewsOccluded()).toBe(true);
      // A held Enter from the press that raised it would press Continue.
      const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
      act(() => document.activeElement!.dispatchEvent(held));
      expect(held.defaultPrevented).toBe(true);
      act(() => confirm.xterm.focus());
      expect(confirm.leased.current).toBe(false);
      expect(confirm.press(confirm.xterm, 'Tab')).toBe(false);
      expect(confirm.press(confirm.xterm, 'Escape')).toBe(false);
      expect(confirm.press(document.body, '1')).toBe(false);
      expect(confirm.dialog()).not.toBeNull();
      expect(confirm.swapped).not.toHaveBeenCalled();
      // Back by a press on its text, which takes the keyboard again.
      act(() => { confirm.dialog()!.querySelector('p')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); });
      expect(document.activeElement?.textContent).toBe('[1] Continue and close 2 other tabs');
      expect(confirm.leased.current).toBe(true);
      // Closed by a click, it hands the focus to its pane.
      const cancel = [...confirm.dialog()!.querySelectorAll('button')].find(button => button.textContent === '[Esc] Cancel')!;
      act(() => { cancel.focus(); cancel.click(); });
      expect(confirm.dialog()).toBeNull();
      expect(document.activeElement).toBe(confirm.pane());
    } finally {
      await confirm.unmount();
    }
  });

  it('keeps the Esc that closed it from the terminal until released', async () => {
    const confirm = await mountConfirm();
    try {
      const seen: string[] = [];
      confirm.xterm.addEventListener('keydown', () => seen.push('down'));
      confirm.xterm.addEventListener('keyup', () => seen.push('up'));
      act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })); });
      expect(confirm.dialog()).toBeNull();
      act(() => confirm.xterm.focus());
      act(() => { confirm.xterm.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', repeat: true, bubbles: true, cancelable: true })); });
      act(() => { confirm.xterm.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', code: 'Escape', bubbles: true })); });
      expect(seen).toEqual([]);
    } finally {
      await confirm.unmount();
    }
  });

  // A hidden Workspace stays mounted, inert: the confirm must go with it, not stay drawn over the next.
  it('hides and goes inert with its Workspace', async () => {
    const confirm = await mountConfirm(true);
    try {
      expect(confirm.dialog()?.closest('[inert]')).not.toBeNull();
      // Webview panes in the Workspace the user switched to stay drawn.
      expect(paneWebviewsOccluded()).toBe(false);
      (document.activeElement as HTMLElement | null)?.blur();
      expect(confirm.press(document.body, '1')).toBe(false);
      expect(confirm.swapped).not.toHaveBeenCalled();
    } finally {
      await confirm.unmount();
    }
  });
});
