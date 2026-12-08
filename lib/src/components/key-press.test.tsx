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

it('a modal choice and a numbered menu row sink when their key presses them', () => {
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
});

const key = (type: 'keydown' | 'keyup', code: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent(type, { code, key: code, bubbles: true, cancelable: true, ...init });
  window.dispatchEvent(event);
  return event;
};

function contextControl(code: string) {
  const control = button({ 'data-context-key': code });
  const onClick = vi.fn();
  control.addEventListener('click', onClick);
  return { control, onClick };
}

it('a context control stays down while its key does, and acts on the release', () => {
  const { control, onClick } = contextControl('c');
  expect(activateContextKey(document.body, 'c', 'c')).toBe(true);
  expect(pressed(control)).toBe(true);
  expect(onClick).not.toHaveBeenCalled();
  key('keyup', 'other');
  expect(onClick).not.toHaveBeenCalled();
  key('keyup', 'c');
  expect(onClick).toHaveBeenCalledOnce();
  expect(pressed(control)).toBe(false);
  key('keyup', 'c');
  expect(onClick).toHaveBeenCalledOnce();
});

it('a second key acts the held one at once, so rolled keys act in order', () => {
  const first = contextControl('c');
  const second = contextControl('t');
  activateContextKey(document.body, 'c', 'c');
  key('keydown', 't');
  expect(first.onClick).toHaveBeenCalledOnce();
  activateContextKey(document.body, 't', 't');
  key('keyup', 'c');
  expect(second.onClick).not.toHaveBeenCalled();
  key('keyup', 't');
  expect(second.onClick).toHaveBeenCalledOnce();
});

it('Escape or the window losing focus lets a held control go without acting', () => {
  const { control, onClick } = contextControl('c');
  activateContextKey(document.body, 'c', 'c');
  expect(key('keydown', 'Escape').defaultPrevented).toBe(true);
  key('keyup', 'c');
  activateContextKey(document.body, 'c', 'c');
  window.dispatchEvent(new Event('blur'));
  key('keyup', 'c');
  expect(onClick).not.toHaveBeenCalled();
  expect(pressed(control)).toBe(false);
});

it('a context choice stays down while its digit does, and chooses on the release', () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const onChoose = vi.fn();
  act(() => root.render(<ContextChoices label="Choose" onClose={() => {}} choices={[{ text: 'One', onChoose() {} }, { text: 'Two', onChoose }]} />));
  const two = container.querySelector('[data-choice-key="2"]')!;
  const focused = document.activeElement!;
  act(() => { focused.dispatchEvent(new KeyboardEvent('keydown', { key: '2', code: 'Digit2', bubbles: true, cancelable: true })); });
  expect(pressed(two)).toBe(true);
  expect(onChoose).not.toHaveBeenCalled();
  act(() => { focused.dispatchEvent(new KeyboardEvent('keyup', { key: '2', code: 'Digit2', bubbles: true, cancelable: true })); });
  expect(onChoose).toHaveBeenCalledOnce();
  act(() => root.unmount());
});
