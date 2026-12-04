/**
 * @vitest-environment jsdom
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setNativeFieldValue } from '../lib/dom';
import {
  _resetTerminalFontSettingForTesting,
  getTerminalFontSetting,
  updateTerminalFontSetting,
} from '../lib/terminal-font-settings';
import { TerminalFontSettings } from './TerminalFontSettings';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await act(async () => root.render(<TerminalFontSettings />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  _resetTerminalFontSettingForTesting();
});

function field(index: 0 | 1): HTMLInputElement {
  return container.querySelectorAll('input')[index]!;
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => setNativeFieldValue(input, value));
}

async function enter(input: HTMLInputElement) {
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
}

describe('TerminalFontSettings', () => {
  it('commits on Enter, not per keystroke', async () => {
    await type(field(0), 'Fira');
    expect(getTerminalFontSetting().family).toBeNull();
    await type(field(0), 'Fira Code');
    await enter(field(0));
    expect(getTerminalFontSetting().family).toBe('Fira Code');
  });

  // jsdom sets no editor font, so the host's is the fallback: SF Mono, 12px.
  it('shows the host font until one is chosen', () => {
    expect(field(0).value).toBe('SF Mono');
    expect(field(1).value).toBe('12');
  });

  it('follows the host again when given its value', async () => {
    act(() => updateTerminalFontSetting({ family: 'Fira Code', size: 16 }));
    await type(field(0), 'SF Mono');
    await enter(field(0));
    await type(field(1), '12');
    await enter(field(1));
    expect(getTerminalFontSetting()).toEqual({ family: null, size: null });
  });

  it('hands the size back to the host when emptied, and snaps back from zero', async () => {
    act(() => updateTerminalFontSetting({ size: 16 }));
    await type(field(1), '0');
    await enter(field(1));
    expect(getTerminalFontSetting().size).toBe(16);
    expect(field(1).value).toBe('16');

    await type(field(1), '');
    await enter(field(1));
    expect(getTerminalFontSetting().size).toBeNull();
    expect(field(1).value).toBe('12');
  });
});
