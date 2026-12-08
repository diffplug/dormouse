// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { answerModalChoice, PRESS_SHRINK_CLASS } from './design';
import { KEY_PRESS_MS, pickByDigit, pressByKey } from './focus-step';
import { activateContextKey } from './wall/context-keys';
import { ContextChoices } from './wall/TerminalContextView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

function button(attributes: Record<string, string> = {}) {
  const element = document.createElement('button');
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  document.body.append(element);
  return element;
}

const pressed = (element: Element) => element.hasAttribute('data-key-pressed');

it('a key press clicks the button and holds it down for one beat', () => {
  const target = button();
  const onClick = vi.fn();
  target.addEventListener('click', onClick);
  pressByKey(target);
  expect(onClick).toHaveBeenCalledOnce();
  expect(pressed(target)).toBe(true);
  vi.advanceTimersByTime(KEY_PRESS_MS);
  expect(pressed(target)).toBe(false);
  expect(PRESS_SHRINK_CLASS).toContain('data-key-pressed:scale-[0.97]');
});

it('a modal choice, a numbered menu row and a context control sink when their key presses them', () => {
  const modal = document.createElement('div');
  const choice = document.createElement('button');
  choice.dataset.modalKey = '2';
  modal.append(choice);
  document.body.append(modal);
  answerModalChoice(modal, new KeyboardEvent('keydown', { key: '2', cancelable: true }));
  expect(pressed(choice)).toBe(true);

  const row = button({ 'aria-keyshortcuts': '3' });
  pickByDigit({ key: '3', metaKey: false, ctrlKey: false, altKey: false }, [row]);
  expect(pressed(row)).toBe(true);

  const control = button({ 'data-context-key': 'c' });
  activateContextKey(document.body, 'c');
  expect(pressed(control)).toBe(true);
});

it('a context choice sinks when its digit presses it', () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(<ContextChoices label="Choose" onClose={() => {}} choices={[{ text: 'One', onChoose() {} }, { text: 'Two', onChoose() {} }]} />));
  const two = container.querySelector('[data-choice-key="2"]')!;
  act(() => { two.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true, cancelable: true })); });
  expect(pressed(two)).toBe(true);
  act(() => root.unmount());
});
