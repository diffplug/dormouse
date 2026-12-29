/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { ToolEditorCloseModalHost } from './ToolEditorCloseModalHost';
import { cancelEditorClose, confirmToolEditorsClose, getEditorClosePrompt, subscribeEditorClosePrompt } from '../lib/tool-editor';
import { clearToolDirty, recordToolDirty } from '../lib/tool-dirty-store';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** The filled buttons: only the one Enter presses may be. */
const primaries = () => [...document.querySelectorAll('[role="dialog"] button.bg-header-active-bg')];

const press = (key: string) => act(async () => {
  // Down and up: a keyed choice acts on its release.
  const target = document.activeElement!;
  for (const type of ['keydown', 'keyup']) target.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }));
});

async function ask(userGesture: boolean, answer: (allowed: Promise<boolean>) => Promise<void>) {
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  act(() => root.render(<ToolEditorCloseModalHost />));
  recordToolDirty('tool-a', true);
  let allowed!: Promise<boolean>;
  act(() => { allowed = confirmToolEditorsClose(['tool-a'], userGesture); });
  try { await answer(allowed); } finally {
    act(() => cancelEditorClose());
    clearToolDirty('tool-a');
    act(() => root.unmount());
  }
}

it('starts a close of the user\'s own on Save, so Enter saves, and answers 2 with Discard', () => ask(true, async allowed => {
  expect(document.activeElement?.textContent).toBe('[1] Save');
  expect(primaries()).toEqual([document.activeElement]);
  await press('2');
  expect(await allowed).toBe(true);
  expect(document.getElementById('save-tool-title')).toBeNull();
}));

// A Tool's own navigation can ask with no gesture: Enter cancels, the numbers still answer.
it('starts a close a Tool raised on a filled Cancel, and answers 2 with Discard', () => ask(false, async allowed => {
  expect(document.activeElement?.textContent).toBe('[Esc] Cancel');
  expect(primaries()).toEqual([document.activeElement]);
  await press('2');
  expect(await allowed).toBe(true);
}));

// A browser blurs a focused button when it turns disabled, as all three do
// while saving; a failed save must hand the keyboard back.
it('returns focus to Save after a failed save, so Enter retries', () => ask(true, async () => {
  const blurWhileSaving = subscribeEditorClosePrompt(() => {
    if (getEditorClosePrompt()?.saving) (document.activeElement as HTMLElement | null)?.blur();
  });
  try {
    await press('1');
  } finally { blurWhileSaving(); }
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
  expect(document.activeElement?.textContent).toBe('[1] Save');
}));
