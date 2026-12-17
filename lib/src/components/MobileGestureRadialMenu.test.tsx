/**
 * @vitest-environment jsdom
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MobileGestureRadialMenu } from './MobileGestureRadialMenu';
import {
  completeMobileGesture,
  mobileGestureStateFromPoints,
  MOBILE_GESTURE_DIRECTION_VECTORS,
  RADIUS_SELECT,
  type MobileGesturePoint,
  type MobileGestureTrackingState,
} from '../lib/mobile-gesture-menu';
import { installFakeFrames } from './motion-test-utils';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const motion = installFakeFrames();
const ORIGIN: MobileGesturePoint = { x: 200, y: 200 };
const SE = MOBILE_GESTURE_DIRECTION_VECTORS.se;
const NW = MOBILE_GESTURE_DIRECTION_VECTORS.nw;

/** A drag `distance` along southeast: past `RADIUS_SELECT` it opens the
 *  southeast options, and further out it overshoots them. */
function southeast(...distances: number[]): MobileGestureTrackingState {
  return mobileGestureStateFromPoints(
    distances.map((distance) => ({ x: ORIGIN.x + SE.x * distance, y: ORIGIN.y + SE.y * distance })),
    ORIGIN,
  );
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(state: MobileGestureTrackingState): void {
  act(() => root.render(<MobileGestureRadialMenu state={state} />));
}

/** A label's anchor, which tracks the finger, and its eased offset from it. */
function label(text: string): { anchor: string; eased: string } {
  const chip = [...container.querySelectorAll('div')].find((el) => el.textContent === text && el.children.length === 0)!;
  const box = chip.closest<HTMLElement>('.absolute')!;
  return { anchor: box.style.translate, eased: box.style.transform };
}

describe('MobileGestureRadialMenu', () => {
  it('pops the circle and labels in on touch-down, and tweens them once a group opens', () => {
    render(southeast(1));
    expect(container.querySelector('.mobile-gesture-circle-spawn')).not.toBeNull();
    expect(container.querySelector('.mobile-gesture-chip-spawn')).not.toBeNull();
    render(southeast(1, RADIUS_SELECT + 1));
    expect(container.querySelector('.mobile-gesture-circle-spawn, .mobile-gesture-chip-spawn')).toBeNull();
  });

  it('moves the opened options with an overshooting drag 1:1, easing none of it', () => {
    render(southeast(RADIUS_SELECT + 1));
    const opened = label('Enter');
    render(southeast(RADIUS_SELECT + 1, RADIUS_SELECT * 2));
    const overshot = label('Enter');
    expect(overshot.eased).toBe(opened.eased);
    expect(overshot.anchor).not.toBe(opened.anchor);
  });

  it('fades the chosen group in place as Quit opens, and pops the Quit options in', () => {
    // Northwest opens Esc, ⌃C, and Quit; Quit sits south of their origin.
    const opened = { x: ORIGIN.x + NW.x * (RADIUS_SELECT + 1), y: ORIGIN.y + NW.y * (RADIUS_SELECT + 1) };
    render(mobileGestureStateFromPoints([opened], ORIGIN));
    const before = ['Esc', '⌃C', 'Quit'].map(label);
    const quit = mobileGestureStateFromPoints([opened, { x: opened.x, y: opened.y + RADIUS_SELECT + 1 }], ORIGIN);
    expect(quit.phase).toBe('quit');
    render(quit);
    expect(['Esc', '⌃C', 'Quit'].map(label)).toEqual(before);
    expect(container.querySelectorAll('.mobile-gesture-chip-spawn')).toHaveLength(3);
  });

  it('fades a selection in place under reduced motion', () => {
    const chosen = completeMobileGesture(mobileGestureStateFromPoints([{ x: ORIGIN.x + RADIUS_SELECT + 1, y: ORIGIN.y }], ORIGIN))!;
    render(chosen);
    expect(container.innerHTML).toContain('scale(2.4)');
    motion.reduceMotion();
    render({ ...chosen });
    expect(container.innerHTML).not.toMatch(/scale\((?!1\))/);
  });
});
