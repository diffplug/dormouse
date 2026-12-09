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

/** A Wall's cell as WorkspaceWindow renders it. */
function wall(id: string, shown: boolean): HTMLElement {
  const el = document.body.appendChild(document.createElement('div'));
  el.dataset.workspaceWall = id;
  el.dataset.workspaceShown = String(shown);
  return el;
}

describe('parked focus', () => {
  /** The leaves `workspace:1`'s store holds parked. */
  const parked = new Set<string>();
  let parkedFrame: HTMLIFrameElement;
  let visibleFrame: HTMLIFrameElement;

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

  it('names a focused element inside a hidden Workspace, parked or not', () => {
    const hidden = document.body.appendChild(document.createElement('div'));
    hidden.dataset.workspaceShown = 'false';
    const frame = hidden.appendChild(document.createElement('iframe'));
    frame.focus();
    expect(unseenFocusHolder()).toBe(frame);
    hidden.dataset.workspaceShown = 'true';
    expect(unseenFocusHolder()).toBeNull();
  });

  it('takes focus out of a frame in a hidden Workspace on its poll', () => {
    const refocus = vi.fn();
    const hidden = document.body.appendChild(document.createElement('div'));
    hidden.dataset.workspaceShown = 'false';
    const frame = hidden.appendChild(document.createElement('iframe'));
    const stop = watchKeyboardFocus(refocus);
    try {
      frame.focus();
      vi.advanceTimersByTime(PARKED_FOCUS_POLL_MS);
      expect(document.activeElement).toBe(document.body);
      expect(refocus).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
  });

  it('takes focus out of a parked frame one task after the window blurs, never inside the handler', () => {
    const refocus = vi.fn();
    const stop = watchKeyboardFocus(refocus);
    try {
      parkedFrame.focus();
      window.dispatchEvent(new FocusEvent('blur'));
      expect(document.activeElement).toBe(parkedFrame);
      expect(refocus).not.toHaveBeenCalled();
      vi.advanceTimersByTime(0);
      expect(document.activeElement).toBe(document.body);
      expect(refocus).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
  });

  it('leaves a frame that is not parked, and any element outside a parked leaf, alone', () => {
    const refocus = vi.fn();
    const field = document.body.appendChild(document.createElement('input'));
    const stop = watchKeyboardFocus(refocus);
    try {
      for (const el of [visibleFrame, field]) {
        el.focus();
        window.dispatchEvent(new FocusEvent('blur'));
        vi.advanceTimersByTime(PARKED_FOCUS_POLL_MS);
        expect(document.activeElement).toBe(el);
      }
      expect(refocus).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });

  it('finds a frame-to-frame move, which blurs nothing here, on its poll', () => {
    const refocus = vi.fn();
    const stop = watchKeyboardFocus(refocus);
    try {
      visibleFrame.focus();
      parkedFrame.focus();
      vi.advanceTimersByTime(PARKED_FOCUS_POLL_MS);
      expect(document.activeElement).toBe(document.body);
      expect(refocus).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
  });

  it('stops watching and removes its focus sink when torn down', () => {
    const refocus = vi.fn();
    const before = document.body.childElementCount;
    const stop = watchKeyboardFocus(refocus);
    expect(document.body.childElementCount).toBe(before + 1);
    stop();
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

    it('takes focus back from a page parked there, never handing that Wall the keyboard', () => {
      const { otherParked } = besideMain();
      const refocus = vi.fn();
      const stop = watchKeyboardFocus(refocus);
      try {
        otherParked.focus();
        vi.advanceTimersByTime(PARKED_FOCUS_POLL_MS);
        expect(document.activeElement).toBe(document.body);
        expect(refocus).toHaveBeenCalledOnce();
        expect(getActiveWorkspaceId()).toBe('workspace:1');
      } finally {
        stop();
      }
    });

    it('takes focus back from an inert subtree there, never handing that Wall the keyboard', () => {
      const { other } = besideMain();
      const subtree = other.appendChild(document.createElement('div'));
      const frame = subtree.appendChild(document.createElement('iframe'));
      const refocus = vi.fn();
      const stop = watchKeyboardFocus(refocus);
      try {
        frame.focus();
        subtree.setAttribute('inert', '');
        vi.advanceTimersByTime(PARKED_FOCUS_POLL_MS);
        expect(document.activeElement).toBe(document.body);
        expect(getActiveWorkspaceId()).toBe('workspace:1');
      } finally {
        stop();
      }
    });

    it('hands the keyboard over when focus moves into a page there the user can see, and only on a move', () => {
      const { otherVisible } = besideMain();
      const refocus = vi.fn();
      otherVisible.focus();
      // A frame that kept focus through a hand-off the other way.
      const stop = watchKeyboardFocus(refocus);
      try {
        vi.advanceTimersByTime(PARKED_FOCUS_POLL_MS);
        expect(getActiveWorkspaceId()).toBe('workspace:1');
        visibleFrame.focus();
        vi.advanceTimersByTime(PARKED_FOCUS_POLL_MS);
        otherVisible.focus();
        vi.advanceTimersByTime(PARKED_FOCUS_POLL_MS);
        expect(getActiveWorkspaceId()).toBe('workspace:2');
        expect(document.activeElement).toBe(otherVisible);
        expect(refocus).not.toHaveBeenCalled();
      } finally {
        stop();
      }
    });
  });
});
