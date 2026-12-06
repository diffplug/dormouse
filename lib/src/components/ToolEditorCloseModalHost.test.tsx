/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { ToolEditorCloseModalHost } from './ToolEditorCloseModalHost';
import { confirmToolEditorsClose } from '../lib/tool-editor';
import { clearToolDirty, recordToolDirty } from '../lib/tool-dirty-store';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it('starts on Save, so Enter saves, and answers 2 with Discard', async () => {
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  act(() => root.render(<ToolEditorCloseModalHost />));
  recordToolDirty('tool-a', true);
  let allowed!: Promise<boolean>;
  act(() => { allowed = confirmToolEditorsClose(['tool-a']); });
  expect(document.activeElement?.textContent).toBe('[1] Save');
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true, cancelable: true })); });
  expect(await allowed).toBe(true);
  expect(document.getElementById('save-tool-title')).toBeNull();
  clearToolDirty('tool-a');
  act(() => root.unmount());
});
