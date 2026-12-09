// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PARKED_FOCUS_POLL_MS, unseenFocusHolder, watchKeyboardFocus } from './parked-focus';
import { registerWallHandle, resetWallHandles, stubWallHandle } from './wall-handles';
import { createWorkspace, getActiveWorkspaceId, resetWorkspaces } from '../../lib/workspace-store';

/** A leaf as LathHost renders it, holding one framed page. */
function leaf(id: string, parked: boolean, parent: HTMLElement = document.body): HTMLIFrameElement {
  const el = parent.appendChild(document.createElement('div'));
  el.dataset.lathLeaf = id;
  if (parked) el.dataset.lathParked = '';
  return el.appendChild(document.createElement('iframe'));
}

/** A Wall's cell as WorkspaceMotion renders it: hidden is inert. */
function wall(id: string | undefined, shown: boolean): HTMLElement {
  const el = document.body.appendChild(document.createElement('div'));
  if (id !== undefined) el.dataset.workspaceWall = id;
  el.dataset.workspaceShown = String(shown);
  if (!shown) el.setAttribute('inert', '');
  return el;
}

describe('parked focus', () => {
  /** The leaves `workspace:1`'s store holds parked. */
  const parked = new Set<string>();
  let parkedFrame: HTMLIFrameElement;
  let visibleFrame: HTMLIFrameElement;
  let stop: (() => void) | null = null;

  /** Starts the watch, torn down after the test; returns its `refocus`. */
  function watch() {
    const refocus = vi.fn();
    stop = watchKeyboardFocus(refocus);
    return refocus;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    resetWorkspaces();
    resetWallHandles();
    registerWallHandle(stubWallHandle('workspace:1', { parksSurface: (id) => parked.has(id) }));
    parked.clear();
    parked.add('surface:p');
    parkedFrame = leaf('surface:p', true);
    visibleFrame = leaf('surface:v', false);
  });

  afterEach(() => {
    stop?.();
    stop = null;
    vi.useRealTimers();
    resetWallHandles();
    document.body.replaceChildren();
  });

  it('names only a focused element inside a leaf the store still holds parked', () => {
    parkedFrame.focus();
    expect(unseenFocusHolder()).toBe(parkedFrame);
    visibleFrame.focus();
    expect(unseenFocusHolder()).toBeNull();
    // A restore unparks in the store before its own focus call reaches the page.
    parkedFrame.focus();
    parked.clear();
    expect(unseenFocusHolder()).toBeNull();
  });

  it('names a focused element inside an inert subtree', () => {
    const subtree = document.body.appendChild(document.createElement('div'));
    const frame = subtree.appendChild(document.createElement('iframe'));
    frame.focus();
    subtree.setAttribute('inert', '');
    expect(unseenFocusHolder()).toBe(frame);
  });

  it('takes focus out of a frame in a hidden Workspace on its poll', () => {
    const frame = wall(undefined, false).appendChild(document.createElement('iframe'));
    const refocus = watch();
    frame.focus();
    vi.advanceTimersByTime(PARKED_FOCUS_POLL_MS);
    expect(document.activeElement).toBe(document.body);
    expect(refocus).toHaveBeenCalledOnce();
  });

  it('takes focus out of a parked frame one task after the window blurs, never inside the handler', () => {
    const refocus = watch();
    parkedFrame.focus();
    window.dispatchEvent(new FocusEvent('blur'));
    expect(document.activeElement).toBe(parkedFrame);
    expect(refocus).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(document.activeElement).toBe(document.body);
    expect(refocus).toHaveBeenCalledOnce();
  });

  it('leaves a frame that is not parked, and any element outside a parked leaf, alone', () => {
    const field = document.body.appendChild(document.createElement('input'));
    const refocus = watch();
    for (const el of [visibleFrame, field]) {
      el.focus();
      window.dispatchEvent(new FocusEvent('blur'));
      vi.advanceTimersByTime(PARKED_FOCUS_POLL_MS);
      expect(document.activeElement).toBe(el);
    }
    expect(refocus).not.toHaveBeenCalled();
  });

  it('finds a frame-to-frame move, which blurs nothing here, on its poll', () => {
    const refocus = watch();
    visibleFrame.focus();
    parkedFrame.focus();
    vi.advanceTimersByTime(PARKED_FOCUS_POLL_MS);
    expect(document.activeElement).toBe(document.body);
    expect(refocus).toHaveBeenCalledOnce();
  });

  it('stops watching and removes its focus sink when torn down', () => {
    const before = document.body.childElementCount;
    const refocus = watch();
    expect(document.body.childElementCount).toBe(before + 1);
    stop!();
    stop = null;
    expect(document.body.childElementCount).toBe(before);
    parkedFrame.focus();
    window.dispatchEvent(new FocusEvent('blur'));
    vi.advanceTimersByTime(PARKED_FOCUS_POLL_MS);
    expect(document.activeElement).toBe(parkedFrame);
    expect(refocus).not.toHaveBeenCalled();
  });

  describe('beside a second shown Wall', () => {
    /** `workspace:1` holds the keyboard; `workspace:2` is shown beside it. */
    function besideMain() {
      createWorkspace({ id: 'workspace:2', activate: false });
      const other = wall('workspace:2', true);
      // That Wall's own store parks it; the active Wall's does not.
      registerWallHandle(stubWallHandle('workspace:2', { parksSurface: (id) => id === 'surface:q' }));
      return { other, otherParked: leaf('surface:q', true, other), otherVisible: leaf('surface:w', false, other) };
    }

    it.each([
      ['a page parked there', (beside: ReturnType<typeof besideMain>) => beside.otherParked],
      ['an inert subtree there', ({ other }: ReturnType<typeof besideMain>) => {
        const subtree = other.appendChild(document.createElement('div'));
        subtree.setAttribute('inert', '');
        return subtree.appendChild(document.createElement('iframe'));
      }],
    ])('takes focus back from %s, never handing that Wall the keyboard', (_, holder) => {
      const frame = holder(besideMain());
      const refocus = watch();
      frame.focus();
      vi.advanceTimersByTime(PARKED_FOCUS_POLL_MS);
      expect(document.activeElement).toBe(document.body);
      expect(refocus).toHaveBeenCalledOnce();
      expect(getActiveWorkspaceId()).toBe('workspace:1');
    });

    it('hands the keyboard over when focus moves into a page there the user can see, and only on a move', () => {
      const { otherVisible } = besideMain();
      otherVisible.focus();
      // A frame that kept focus through a hand-off the other way.
      const refocus = watch();
      vi.advanceTimersByTime(PARKED_FOCUS_POLL_MS);
      expect(getActiveWorkspaceId()).toBe('workspace:1');
      visibleFrame.focus();
      vi.advanceTimersByTime(PARKED_FOCUS_POLL_MS);
      otherVisible.focus();
      vi.advanceTimersByTime(PARKED_FOCUS_POLL_MS);
      expect(getActiveWorkspaceId()).toBe('workspace:2');
      expect(document.activeElement).toBe(otherVisible);
      expect(refocus).not.toHaveBeenCalled();
    });
  });
});
