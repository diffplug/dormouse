/**
 * @vitest-environment jsdom
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetPendingKillsForTesting, addPendingKill, getPendingKills } from '../lib/pending-kills';
import { paneWebviewsOccluded } from '../lib/pane-webview-occlusion';
import { PendingKillOverlay } from './PendingKillOverlay';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<PendingKillOverlay />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  _resetPendingKillsForTesting();
});

function pend(id: string) {
  const actions = { restore: vi.fn(), finalize: vi.fn() };
  act(() => addPendingKill({ kind: 'surface', id, workspaceId: 'ws', title: `title ${id}`, label: 'Terminal' }, actions));
  return actions;
}

const entries = () => [...container.querySelectorAll<HTMLElement>('[data-pending-kill]')];

describe('PendingKillOverlay', () => {
  it('hides pane webviews while any kill is pending', () => {
    expect(paneWebviewsOccluded()).toBe(false);
    const a = pend('a');
    expect(paneWebviewsOccluded()).toBe(true);
    act(() => entries()[0].querySelector<HTMLButtonElement>('button[title="Restore"]')!.click());
    expect(a.restore).toHaveBeenCalled();
    expect(paneWebviewsOccluded()).toBe(false);
  });

  it('shows the newest three on top and collapses the rest to a +N row', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (const id of ['a', 'b', 'c', 'd', 'e']) { vi.advanceTimersByTime(5); pend(id); }
    } finally { vi.useRealTimers(); }
    expect(entries().map(entry => entry.dataset.pendingKill)).toEqual(['surface:e', 'surface:d', 'surface:c']);
    expect(container.textContent).toContain('+2');
    expect(entries()[0].textContent).toContain('title e');
    expect(entries()[0].textContent).toContain('Terminal');
  });

  it('restores on a click and kills at once from its own button', () => {
    const a = pend('a');
    const b = pend('b');
    act(() => entries().find(entry => entry.dataset.pendingKill === 'surface:a')!.querySelector<HTMLButtonElement>('button[title="Restore"]')!.click());
    expect(a.restore).toHaveBeenCalledWith(true);
    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Kill now"]')!.click());
    expect(b.finalize).toHaveBeenCalledTimes(1);
    expect(container.querySelector('ol')).toBeNull();
  });

  it('keeps its top edge put while the pointer is over it, as older entries finalize below', () => {
    pend('a');
    const list = container.querySelector<HTMLElement>('ol')!;
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue({ height: 120 } as DOMRect);
    act(() => list.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: document.body })));
    expect(list.style.minHeight).toBe('120px');
    act(() => list.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body })));
    expect(list.style.minHeight).toBe('');
  });

  it('holds every countdown, the +N row\'s included, while the pointer is over the stack', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (const id of ['a', 'b', 'c', 'd']) { vi.advanceTimersByTime(5); pend(id); }
    } finally { vi.useRealTimers(); }
    const list = container.querySelector<HTMLElement>('ol')!;
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue({ height: 120 } as DOMRect);
    act(() => entries()[0].dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: document.body })));
    expect(getPendingKills().map(kill => kill.resumedAt)).toEqual([null, null, null, null]);
    act(() => list.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body })));
    expect(getPendingKills().every(kill => kill.resumedAt !== null)).toBe(true);
  });

  it('keeps counting down while the window is hidden', () => {
    pend('a');
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(getPendingKills()[0].resumedAt).not.toBeNull();
    visibility.mockRestore();
  });

  it('lets go of a hover hold when the window is hidden or loses focus under a still pointer', () => {
    pend('a');
    const list = container.querySelector<HTMLElement>('ol')!;
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue({ height: 120 } as DOMRect);
    const hover = () => act(() => list.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: document.body })));

    hover();
    expect(getPendingKills()[0].resumedAt).toBeNull();
    // Focus moving into one of the window's own iframes blurs it but keeps the hold.
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    act(() => window.dispatchEvent(new Event('blur')));
    expect(getPendingKills()[0].resumedAt).toBeNull();
    hasFocus.mockReturnValue(false);
    act(() => window.dispatchEvent(new Event('blur')));
    hasFocus.mockRestore();
    expect(getPendingKills()[0].resumedAt).not.toBeNull();
    expect(list.style.minHeight).toBe('');

    hover();
    expect(getPendingKills()[0].resumedAt).toBeNull();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      act(() => document.dispatchEvent(new Event('visibilitychange')));
      expect(getPendingKills()[0].resumedAt).not.toBeNull();
    } finally { visibility.mockRestore(); }
  });

  it('thaws when its last entry leaves under the pointer', () => {
    pend('a');
    const list = container.querySelector<HTMLElement>('ol')!;
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue({ height: 120 } as DOMRect);
    act(() => list.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: document.body })));
    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Kill now"]')!.click());
    pend('b');
    expect(container.querySelector<HTMLElement>('ol')!.style.minHeight).toBe('');
  });
});
