/**
 * @vitest-environment jsdom
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cfg } from '../cfg';
import { HeaderActionButton } from './HeaderActionButton';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<>
    {['Zoom', 'Kill'].map(label => <HeaderActionButton key={label} className="" ariaLabel={label} onClick={() => {}}>{label}</HeaderActionButton>)}
  </>));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const tooltip = () => document.querySelector('[role="tooltip"]')?.textContent ?? null;
const pointer = (label: string, type: 'mouseover' | 'mouseout') => act(() => {
  button(label).dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget: document.body }));
});
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

it('shows a tooltip key that ends in a bracket as one key', () => {
  act(() => root.render(<HeaderActionButton className="" ariaLabel="Forward" tooltip="Forward [⌘]] or [⌘[]" onClick={() => {}}>F</HeaderActionButton>));
  act(() => button('Forward').focus());
  expect([...document.querySelectorAll('[role="tooltip"] span')].map(key => key.textContent)).toEqual(['[⌘]]', '[⌘[]']);
});

it('shows the first tooltip after a rest, its neighbours at once, and on focus at once', () => {
  pointer('Zoom', 'mouseover');
  wait(cfg.overlays.tooltipDelayMs - 1);
  expect(tooltip()).toBeNull();
  wait(1);
  expect(tooltip()).toBe('Zoom');
  // Crossing to the next button shows its tooltip with no rest.
  pointer('Zoom', 'mouseout');
  pointer('Kill', 'mouseover');
  expect(tooltip()).toBe('Kill');
  // A while after the last one hid, a hover rests again.
  pointer('Kill', 'mouseout');
  wait(1000);
  pointer('Zoom', 'mouseover');
  expect(tooltip()).toBeNull();
  pointer('Zoom', 'mouseout');
  wait(cfg.overlays.tooltipDelayMs);
  expect(tooltip()).toBeNull();
  act(() => button('Kill').focus());
  expect(tooltip()).toBe('Kill');
});
