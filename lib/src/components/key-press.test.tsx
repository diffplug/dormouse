// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { answerModalChoice, POPUP_MENU_ITEM_CLASS, PRESS_SHRINK_CLASS, themePreviewButton } from './design';
import { holdKeyPress, pickByDigit } from './focus-step';
import { activateContextKey } from './wall/context-keys';
import { ContextChoices } from './wall/TerminalContextView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// A press a test leaves held would act on the next test's first key.
afterEach(() => { window.dispatchEvent(new Event('blur')); document.body.replaceChildren(); });

function button(attributes: Record<string, string> = {}) {
  const element = document.createElement('button');
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  document.body.append(element);
  return element;
}

const pressed = (element: Element) => element.hasAttribute('data-key-pressed');

it('a key holds its button down and clicks it on the release; a key with no code clicks at once', () => {
  expect(PRESS_SHRINK_CLASS).toContain('data-key-pressed:scale-[0.97]');
  // The numbered rows a digit presses: Settings' menus and the theme list.
  for (const rows of [POPUP_MENU_ITEM_CLASS, themePreviewButton({ kind: 'entry' })]) expect(rows).toContain(PRESS_SHRINK_CLASS);
  const target = button();
  const onClick = vi.fn();
  target.addEventListener('click', onClick);
  holdKeyPress(target, 'KeyA');
  expect(pressed(target)).toBe(true);
  expect(onClick).not.toHaveBeenCalled();
  window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyA' }));
  expect(onClick).toHaveBeenCalledOnce();
  expect(pressed(target)).toBe(false);
  holdKeyPress(target, '');
  expect(onClick).toHaveBeenCalledTimes(2);
  expect(pressed(target)).toBe(false);
});

it("a chord acts on its modifier's release, which macOS reports when it drops the key's", () => {
  const target = button();
  const onClick = vi.fn();
  target.addEventListener('click', onClick);
  holdKeyPress(target, 'KeyC');
  window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', code: 'ShiftLeft' }));
  expect(onClick).not.toHaveBeenCalled();
  window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Meta', code: 'MetaLeft' }));
  expect(onClick).toHaveBeenCalledOnce();
});

it('a modal choice and a numbered menu row stay down while their key does', () => {
  const modal = document.createElement('div');
  const choice = document.createElement('button');
  choice.dataset.modalKey = '2';
  modal.append(choice);
  document.body.append(modal);
  answerModalChoice(modal, new KeyboardEvent('keydown', { key: '2', code: 'Digit2', cancelable: true }));
  expect(pressed(choice)).toBe(true);
  window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Digit2' }));

  const row = button({ 'aria-keyshortcuts': '3' });
  pickByDigit({ key: '3', code: 'Digit3', metaKey: false, ctrlKey: false, altKey: false }, [row]);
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
  act(() => root.render(<ContextChoices label="Choose" choices={[{ text: 'One', onChoose() {} }, { text: 'Two', onChoose }]}>choose</ContextChoices>));
  act(() => container.querySelector('button')!.click());
  const two = container.querySelector('[data-choice-key="2"]')!;
  const focused = document.activeElement!;
  act(() => { focused.dispatchEvent(new KeyboardEvent('keydown', { key: '2', code: 'Digit2', bubbles: true, cancelable: true })); });
  expect(pressed(two)).toBe(true);
  expect(onChoose).not.toHaveBeenCalled();
  act(() => { focused.dispatchEvent(new KeyboardEvent('keyup', { key: '2', code: 'Digit2', bubbles: true, cancelable: true })); });
  expect(onChoose).toHaveBeenCalledOnce();
  act(() => root.unmount());
});
