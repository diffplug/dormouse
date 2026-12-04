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

  it('hands the size back to the host when emptied, and snaps back from zero', async () => {
    act(() => updateTerminalFontSetting({ size: 16 }));
    await type(field(1), '0');
    await enter(field(1));
    expect(getTerminalFontSetting().size).toBe(16);
    expect(field(1).value).toBe('16');

    await type(field(1), '');
    await enter(field(1));
    expect(getTerminalFontSetting().size).toBeNull();
    expect(field(1).value).toBe('');
  });
});
