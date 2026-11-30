/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from 'vitest';
import { cancelEditorClose, confirmToolEditorsClose, decideEditorClose, getEditorClosePrompt, refreshToolsDirty, saveToolEditor, withToolEditorConsent } from './tool-editor';
import { TOOL_STATE_TIMEOUT_MS } from './platform/tool-types';
import { getToolDirty, recordToolDirty, resetToolDirty } from './tool-dirty-store';
import { clearToolAnnounce, getToolAnnounce, recordToolAnnounce, resetToolAnnounces } from './tool-announce-store';
import { forgetToolReports } from './tool-events';
import { setPlatform } from './platform/current';
import type { PlatformAdapter, ToolSaveRequest, ToolSaveResult } from './platform/types';

afterEach(async () => { await decideEditorClose('cancel'); resetToolDirty(); resetToolAnnounces(); vi.restoreAllMocks(); });

it('cancel preserves edits; discard permits only the requested close', async () => {
  recordToolDirty('file', true);
  const cancelled = confirmToolEditorsClose(['file']);
  await decideEditorClose('cancel'); expect(await cancelled).toBe(false);
  const discarded = confirmToolEditorsClose(['file']);
  await decideEditorClose('discard'); expect(await discarded).toBe(true);
  expect(getToolDirty('file')).toBe(true);
});

/** A host that answers each save request with whatever the test resolves. */
function host() {
  const asked: Array<{ request: ToolSaveRequest; answer(result: ToolSaveResult): void }> = [];
  const saveTool = vi.fn((request: ToolSaveRequest) => new Promise<ToolSaveResult>((answer) => { asked.push({ request, answer }); }));
  setPlatform({ saveTool } as unknown as PlatformAdapter);
  return { asked, saveTool };
}
/** A dirty Tool that announced port 5173 and, by default, `save` there. */
function announcedTool(id = 'file', announce: { save?: string; state?: string; port?: number | null } = { save: '/tok/save' }) {
  recordToolAnnounce(id, { port: 5173, name: null, key: null, dehydrate: false, persist: null, ...announce });
  recordToolDirty(id, true);
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

it('saves an announced, serving Tool through the host and closes on its clean answer, before any OSC report', async () => {
  const { asked } = host();
  announcedTool();
  const close = confirmToolEditorsClose(['file']);
  const save = decideEditorClose('save');
  await flush();
  expect(asked.map(({ request }) => request)).toEqual([{ id: 'file', port: 5173, path: '/tok/save', kind: 'save' }]);
  asked[0].answer({ saved: true });
  await save;
  expect(getToolDirty('file')).toBe(false);
  expect(await close).toBe(true);
});

it('an externally cancelled save cannot settle or reopen a newer close prompt', async () => {
  const { asked } = host();
  announcedTool();
  const first = confirmToolEditorsClose(['file']);
  const saving = decideEditorClose('save');
  await flush();
  cancelEditorClose();
  expect(await first).toBe(false);
  const second = confirmToolEditorsClose(['file']);
  const newer = getEditorClosePrompt();
  asked[0].answer({ saved: false, error: 'Late failure', dirty: true });
  await saving;
  expect(getEditorClosePrompt()).toBe(newer);
  await decideEditorClose('cancel');
  expect(await second).toBe(false);
});

it('keeps the old answer without a save announcement, an announced port, or a host that can ask', async () => {
  const { saveTool } = host();
  const OWN_VIEW = 'Save this Tool in its own view, then try closing again.';
  announcedTool('file', {});
  expect(await saveToolEditor('file')).toBe(OWN_VIEW);
  announcedTool('file', { save: '/tok/save', port: null });
  expect(await saveToolEditor('file')).toBe(OWN_VIEW);
  clearToolAnnounce('file');
  expect(await saveToolEditor('file')).toBe(OWN_VIEW);
  expect(saveTool).not.toHaveBeenCalled();
  announcedTool();
  setPlatform({} as PlatformAdapter);
  expect(await saveToolEditor('file')).toBe(OWN_VIEW);
});

it('records the Tool\'s own dirty answer and shows its error, keeping the prompt open', async () => {
  const { asked } = host();
  announcedTool();
  const close = confirmToolEditorsClose(['file']);
  const save = decideEditorClose('save');
  await flush();
  recordToolDirty('file', false);
  asked[0].answer({ saved: false, error: 'Disk full', dirty: true });
  await save;
  expect(getToolDirty('file')).toBe(true);
  expect(getEditorClosePrompt()?.error).toBe('Disk full');
  await decideEditorClose('cancel'); expect(await close).toBe(false);
});

it('records nothing when the announcing run ended while it saved, even for a new run at the same address', async () => {
  const { asked } = host();
  announcedTool();
  const saving = saveToolEditor('file');
  await flush();
  forgetToolReports('file');
  recordToolAnnounce('file', { port: 5173, save: '/tok/save', name: null, key: null, dehydrate: false, persist: null });
  asked[0].answer({ saved: true });
  expect(await saving).toBeNull();
  expect(getToolDirty('file')).toBeNull();
});

it('accepts a clean answer after an equivalent save endpoint is re-announced', async () => {
  const { asked } = host();
  announcedTool();
  const saving = saveToolEditor('file');
  recordToolAnnounce('file', { ...getToolAnnounce('file')!, name: 'Updated title' });
  asked[0].answer({ saved: true });
  expect(await saving).toBeNull();
  expect(getToolDirty('file')).toBe(false);
});

it.each(['repeated dirty', 'clean then dirty'])('keeps the close prompt open for %s during a host save', async scenario => {
  const { asked } = host();
  announcedTool();
  const close = confirmToolEditorsClose(['file']);
  const saving = decideEditorClose('save');
  if (scenario === 'clean then dirty') recordToolDirty('file', false);
  recordToolDirty('file', true);
  asked[0].answer({ saved: true });
  await saving;
  expect(getToolDirty('file')).toBe(true);
  expect(getEditorClosePrompt()?.error).toMatch(/New edits/);
  await decideEditorClose('cancel');
  expect(await close).toBe(false);
});

/** A Tool that announced `state`, last reported `dirty`. */
function stateTool(dirty: boolean | null, id = 'file') {
  recordToolAnnounce(id, { port: 5173, save: '/tok/save', state: '/tok/state', name: null, key: null, dehydrate: false, persist: null });
  recordToolDirty(id, dirty);
}

it('a close asks a Tool that announced state first, and prompts for edits its report has not delivered', async () => {
  const { asked } = host();
  stateTool(false);
  const close = confirmToolEditorsClose(['file']);
  await flush();
  expect(asked.map(({ request }) => request)).toEqual([{ id: 'file', port: 5173, path: '/tok/state', kind: 'state' }]);
  expect(getEditorClosePrompt()).toBeNull();
  asked[0].answer({ saved: false, error: 'The Tool still reports unsaved changes.', dirty: true });
  await flush();
  expect(getToolDirty('file')).toBe(true);
  expect(getEditorClosePrompt()?.items.map(({ id }) => id)).toEqual(['file']);
  await decideEditorClose('cancel'); expect(await close).toBe(false);

  // A consent-gated action (a reload, a renderer change) asks as well.
  recordToolDirty('file', false);
  const action = vi.fn();
  withToolEditorConsent('file', action);
  expect(action).not.toHaveBeenCalled();
  await flush();
  asked[1].answer({ saved: true });
  await flush();
  expect(action).toHaveBeenCalledOnce();
});

it('a failed or unanswered ask keeps the dirty state the store holds', async () => {
  vi.useFakeTimers();
  try {
    const { asked } = host();
    stateTool(true);
    const failed = refreshToolsDirty(['file'])!;
    asked[0].answer({ saved: false, error: 'The Tool could not be reached to save.' });
    await failed;
    expect(getToolDirty('file')).toBe(true);
    recordToolDirty('file', false);
    const unanswered = refreshToolsDirty(['file'])!;
    await vi.advanceTimersByTimeAsync(TOOL_STATE_TIMEOUT_MS);
    await unanswered;
    asked[1].answer({ saved: false, error: 'late', dirty: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(getToolDirty('file')).toBe(false);
    // Nothing to ask is no wait at all.
    expect(refreshToolsDirty(['other'])).toBeNull();
  } finally { vi.useRealTimers(); }
});

it('a clean answer never clears a dirty store: the prompt still shows', async () => {
  const { asked } = host();
  stateTool(true);
  const close = confirmToolEditorsClose(['file']);
  await flush();
  asked[0].answer({ saved: true });
  await flush();
  expect(getToolDirty('file')).toBe(true);
  expect(getEditorClosePrompt()?.items.map(({ id }) => id)).toEqual(['file']);
  await decideEditorClose('cancel'); expect(await close).toBe(false);
  // Nor one reported during the ask.
  recordToolDirty('file', false);
  const refreshing = refreshToolsDirty(['file'])!;
  recordToolDirty('file', true);
  asked[1].answer({ saved: true });
  await refreshing;
  expect(getToolDirty('file')).toBe(true);
});
