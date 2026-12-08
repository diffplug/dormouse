/**
 * @vitest-environment jsdom
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setNativeFieldValue } from '../lib/dom';
import {
  _resetTerminalFontSettingForTesting,
  getTerminalFontSetting,
  updateTerminalFontSetting,
} from '../lib/terminal-font-settings';
import { TerminalFontSettings } from './TerminalFontSettings';
import { stubResizeObserver } from './wall/wall-test-utils';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  stubResizeObserver(400);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await act(async () => root.render(<TerminalFontSettings />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  _resetTerminalFontSettingForTesting();
  vi.unstubAllGlobals();
});

const trigger = () => container.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
const sizeField = () => container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;

async function click(element: Element) {
  await act(async () => (element as HTMLElement).click());
}

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find(
    (el) => el.getAttribute('aria-label') === label || el.textContent === label,
  );
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

const rows = () => [...container.querySelectorAll<HTMLElement>('[role^="menuitem"]')];

async function pick(label: string) {
  await click(trigger());
  // A row reads its label, then its key.
  const item = rows().find((el) => el.textContent?.replace(/\[\d\]$/, '') === label);
  if (!item) throw new Error(`no menu item ${label}`);
  await click(item);
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => setNativeFieldValue(input, value));
}

async function enter(input: HTMLInputElement) {
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
}

// jsdom sets no editor font and has no canvas, so the host's font is the
// fallback stack's first name, SF Mono at 12px, and every known font counts
// as installed.
describe('TerminalFontSettings', () => {
  it('shows the host font until one is chosen', () => {
    expect(trigger().textContent).toBe('SF Mono');
    expect(sizeField().value).toBe('12');
  });

  it('picks a family from the menu, and the host family follows the host again', async () => {
    await pick('Fira Code');
    expect(getTerminalFontSetting().family).toBe('Fira Code');
    expect(trigger().textContent).toBe('Fira Code');
    await pick('SF Mono');
    expect(getTerminalFontSetting().family).toBeNull();
  });

  it('opens on the chosen row, picks a row by its number, and hands focus back to the trigger', async () => {
    const key = async (init: KeyboardEventInit) => {
      // Down and up: a keyed choice acts on its release.
      await act(async () => { const target = document.activeElement!; for (const type of ['keydown', 'keyup']) target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })); });
    };
    await click(trigger());
    expect(document.activeElement).toBe(rows().find((row) => row.getAttribute('aria-checked') === 'true'));
    expect(rows()[1].getAttribute('aria-keyshortcuts')).toBe('2');
    expect(rows()[1].textContent).toMatch(/\[2\]$/);
    const second = rows()[1].textContent!.replace(/\[2\]$/, '');
    await key({ key: '2' });
    expect(getTerminalFontSetting().family).toBe(second);
    expect(document.activeElement).toBe(trigger());

    // Other… keeps one key however many fonts there are; Escape closes.
    await click(trigger());
    await key({ key: '0' });
    expect(document.activeElement).toBe(container.querySelector('input[aria-label="Terminal font name"]'));
    await click(button('Cancel'));
    await click(trigger());
    await key({ key: 'Escape' });
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('takes any name through Other…, committed on Enter or Use font, not per keystroke', async () => {
    await pick('Other…');
    const input = () => container.querySelector<HTMLInputElement>('input[aria-label="Terminal font name"]')!;
    await type(input(), 'My');
    expect(getTerminalFontSetting().family).toBeNull();
    await type(input(), 'My Font');
    await enter(input());
    expect(getTerminalFontSetting().family).toBe('My Font');
    expect(trigger().textContent).toBe('My Font');
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    // The custom name comes back for editing.
    await pick('Other…');
    expect(input().value).toBe('My Font');
    await type(input(), 'Other Font');
    await click(button('Use font'));
    expect(getTerminalFontSetting().family).toBe('Other Font');
  });

  it('Cancel leaves the family as it was', async () => {
    await pick('Other…');
    await type(container.querySelector<HTMLInputElement>('input[aria-label="Terminal font name"]')!, 'My Font');
    await click(button('Cancel'));
    expect(getTerminalFontSetting().family).toBeNull();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it('steps the size, following the host again on its size, and stops at the bounds', async () => {
    await click(button('Larger terminal font'));
    expect(getTerminalFontSetting().size).toBe(13);
    expect(sizeField().value).toBe('13');
    await click(button('Smaller terminal font'));
    expect(getTerminalFontSetting().size).toBeNull();

    act(() => updateTerminalFontSetting({ size: 48 }));
    expect(button('Larger terminal font').disabled).toBe(true);
    act(() => updateTerminalFontSetting({ size: 6 }));
    expect(button('Smaller terminal font').disabled).toBe(true);
  });

  it('follows the host size again when emptied, and snaps back from zero', async () => {
    act(() => updateTerminalFontSetting({ size: 16 }));
    await type(sizeField(), '0');
    await enter(sizeField());
    expect(getTerminalFontSetting().size).toBe(16);
    expect(sizeField().value).toBe('16');

    await type(sizeField(), '');
    await enter(sizeField());
    expect(getTerminalFontSetting().size).toBeNull();
    expect(sizeField().value).toBe('12');
  });
});
