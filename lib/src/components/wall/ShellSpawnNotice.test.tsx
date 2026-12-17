/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShellSpawnNotice, type ShellSpawnNoticeState } from './ShellSpawnNotice';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let visibility: DocumentVisibilityState;
const pane = document.createElement('div');
const notice: ShellSpawnNoticeState = { id: 'a', text: 'Switched to bash', nonce: 1, duration: 1500 };

function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('ShellSpawnNotice', () => {
  it('holds its timer and fade while the window is hidden, so it never expires unseen', () => {
    const onExpire = vi.fn();
    act(() => root.render(<ShellSpawnNotice notice={notice} onExpire={onExpire} paneElements={new Map([['a', pane]])} version={0} />));
    const element = () => container.querySelector<HTMLElement>('.shell-spawn-notice')!;
    act(() => { vi.advanceTimersByTime(500); });
    setVisibility('hidden');
    expect(element().style.animationPlayState).toBe('paused');
    act(() => { vi.advanceTimersByTime(5000); });
    expect(onExpire).not.toHaveBeenCalled();
    setVisibility('visible');
    expect(element().style.animationPlayState).toBe('');
    act(() => { vi.advanceTimersByTime(999); });
    expect(onExpire).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(onExpire).toHaveBeenCalledWith(1);
  });
});
