/**
 * @vitest-environment jsdom
 */
import { act, StrictMode, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LATH_MOTION_MS } from '../lib/lath/animator';
import { MOTION_MS } from './design';
import { useAnchoredModalMotion } from './anchored-modal-motion';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
/** Each element's animations, as `from → to` of the property it animates. */
let played: { element: string; from: string; to: string; duration: number; fill: FillMode }[];
let close: () => void;
/** Elements with an uncancelled animation: each sits on its first frame. */
let live: Set<HTMLElement>;
const ANCHOR = '300,400,20,10';

function Harness({ onClosed }: { onClosed: () => void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  close = useAnchoredModalMotion(surface, anchor, onClosed);
  return (
    <>
      <button ref={anchor} data-rect={ANCHOR} />
      <div data-name="overlay"><div ref={surface} data-name="surface" data-rect="100,200,200,100" /></div>
    </>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  played = [];
  live = new Set();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  // `left,top,width,height`, from each element's `data-rect`; an animated
  // surface's first frame lies over the anchor.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const rect = live.has(this) ? ANCHOR : this.dataset.rect ?? '0,0,0,0';
    const [left, top, width, height] = rect.split(',').map(Number);
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
  });
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    value(this: HTMLElement, keyframes: Keyframe[], { duration, fill }: KeyframeAnimationOptions) {
      const property = 'transform' in keyframes[0] ? 'transform' : 'opacity';
      played.push({ element: this.dataset.name!, from: String(keyframes[0][property]), to: String(keyframes[1][property]), duration: Number(duration), fill: fill! });
      live.add(this);
      return { cancel: () => { live.delete(this); } };
    },
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('useAnchoredModalMotion', () => {
  it('expands out of its anchor, then collapses back into it before closing, once', async () => {
    const onClosed = vi.fn();
    // StrictMode re-runs the mount effect, which must not measure the first run's frame.
    await act(async () => root.render(<StrictMode><Harness onClosed={onClosed} /></StrictMode>));
    // An expand that held its last frame would offset the dialog's fixed menus.
    expect(played.slice(-2)).toEqual([
      { element: 'surface', from: 'translate(200px, 200px) scale(0.1, 0.1)', to: 'none', duration: LATH_MOTION_MS, fill: 'none' },
      { element: 'overlay', from: '0', to: '1', duration: LATH_MOTION_MS, fill: 'none' },
    ]);

    played = [];
    act(() => close());
    act(() => close());
    expect(played).toEqual([
      { element: 'surface', from: 'none', to: 'translate(200px, 200px) scale(0.1, 0.1)', duration: MOTION_MS.fast, fill: 'forwards' },
      { element: 'overlay', from: '1', to: '0', duration: MOTION_MS.fast, fill: 'forwards' },
    ]);
    expect(onClosed).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(MOTION_MS.fast));
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it('opens and closes at once without Web Animations', async () => {
    delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
    const onClosed = vi.fn();
    await act(async () => root.render(<Harness onClosed={onClosed} />));
    act(() => close());
    expect(onClosed).toHaveBeenCalledTimes(1);
  });
});
