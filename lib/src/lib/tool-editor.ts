import { messageOf } from './errors';
import { getToolDirty, getToolDirtyRevision, recordToolDirty } from './tool-dirty-store';
import { getToolEndpoint } from './tool-announce-store';
import { getPlatformOrNull } from './platform/current';
import { TOOL_STATE_TIMEOUT_MS } from './platform/tool-types';
import type { PlatformAdapter } from './platform/types';
import type { ToolSaveEndpoint } from './tool-save-endpoint';
import { wallHandleOwning } from '../components/wall/wall-handles';

const listeners = new Set<() => void>();
export type EditorClosePrompt = { items: readonly { id: string; label: string }[]; saving: boolean; error?: string };
let prompt: EditorClosePrompt | null = null;
let settle: ((answer: boolean) => void) | null = null;
const emit = () => { for (const listener of listeners) listener(); };
export const getEditorClosePrompt = () => prompt;
export const subscribeEditorClosePrompt = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

const NEWER_EDITS = 'New edits arrived while saving. Save again or cancel.';
/** A close that did not ask, or was cancelled, keeps a dirty Tool open. */
export const UNSAVED_TOOL_REFUSAL = 'Tool has unsaved changes. Save or discard them, then close it again.';
export const UNSAVED_TOOL_MOVE_REFUSAL = 'Tool has unsaved changes. Save or discard them before moving this Workspace.';

function finish(answer: boolean): void {
  const resolve = settle;
  settle = null; prompt = null; emit(); resolve?.(answer);
}

/** A state answer only raises the dirty bit, for the run and endpoint asked:
 *  it comes from the Tool's own record, which can lag a report still on its
 *  way, while a dirty store came from a real report that only the ordered
 *  OSC stream may clear. */
async function askToolState(platform: PlatformAdapter, id: string, endpoint: ToolSaveEndpoint): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([
    platform.saveTool!({ id, ...endpoint, kind: 'state' }).catch(() => null),
    new Promise<null>(resolve => { timer = setTimeout(resolve, TOOL_STATE_TIMEOUT_MS, null); }),
  ]);
  clearTimeout(timer);
  if (result && !result.saved && result.dirty === true && getToolEndpoint(id, 'state') === endpoint) recordToolDirty(id, true);
}

/**
 * Before the host acts on Tools on the strength of their dirty state, asks
 * each whose launched run announced `state`, recording a dirty answer: the
 * store can lag a report still on its way. Null
 * when none can be asked, so a caller need not wait. A Tool the platform
 * cannot ask, or whose ask fails or misses `TOOL_STATE_TIMEOUT_MS`, keeps
 * the state the store holds.
 */
export function refreshToolsDirty(ids: readonly string[]): Promise<void> | null {
  const platform = getPlatformOrNull();
  if (!platform?.saveTool) return null;
  const asks = ids.flatMap(id => {
    const endpoint = getToolEndpoint(id, 'state');
    return endpoint ? [askToolState(platform, id, endpoint)] : [];
  });
  return asks.length ? Promise.all(asks).then(() => {}) : null;
}

export function withToolEditorConsent(id: string, action: () => void): void {
  const asking = refreshToolsDirty([id]);
  if (!asking && getToolDirty(id) !== true) { action(); return; }
  void (asking ?? Promise.resolve()).then(() => confirmToolEditorsClose([id], false)).then(allowed => { if (allowed) action(); });
}

/** False cancels the destructive action. Discard is permission for that action
 * only: it never declares an unsaved document clean. Asks the Tools first
 * (`refreshToolsDirty`) unless the caller just did (`refresh: false`). */
export function confirmToolEditorsClose(ids: readonly string[], refresh = true): Promise<boolean> {
  const asking = refresh ? refreshToolsDirty(ids) : null;
  return asking ? asking.then(() => confirmDirty(ids)) : confirmDirty(ids);
}
function confirmDirty(ids: readonly string[]): Promise<boolean> {
  const dirty = ids.filter(id => getToolDirty(id) === true);
  if (!dirty.length) return Promise.resolve(true);
  if (prompt) return Promise.resolve(false);
  prompt = { items: dirty.map(id => ({ id, label: toolEditorLabel(id) })), saving: false };
  const result = new Promise<boolean>(resolve => { settle = resolve; });
  emit();
  return result;
}
/** Native teardown cancellation can arrive while a save is in flight. Stop
 * waiting for consent without cancelling the already requested disk write. */
export const cancelEditorClose = (): void => finish(false);

/** A Tool whose live announcement carries `save` is asked by the host,
 *  mounted or not; any other saves in its own view. */
async function saveEditor(id: string): Promise<void> {
  if (getToolDirty(id) !== true) return;
  const endpoint = getToolEndpoint(id, 'save');
  const platform = getPlatformOrNull();
  if (!endpoint || !platform?.saveTool) throw new Error('Save this Tool in its own view, then try closing again.');
  const revision = getToolDirtyRevision(id);
  const result = await platform.saveTool({ id, ...endpoint, kind: 'save' });
  // HTTP and OSC arrive independently: a clean reply cannot acknowledge edits
  // reported since the request began, even if the dirty bit never toggled.
  const dirty = result.saved ? false : result.dirty;
  const newerDirty = getToolDirty(id) === true && getToolDirtyRevision(id) !== revision;
  if (dirty !== undefined && getToolEndpoint(id, 'save') === endpoint && (dirty || !newerDirty)) recordToolDirty(id, dirty);
  if (!result.saved) throw new Error(result.error);
}

/** Save `id` for a close another device asked for, answering why it did not. */
export async function saveToolEditor(id: string): Promise<string | null> {
  try {
    await saveEditor(id);
    return getToolDirty(id) === true ? NEWER_EDITS : null;
  } catch (error) {
    return messageOf(error);
  }
}

/** The label a prompt names `id` by: its target, else its title, as its Wall
 *  holds them, whatever renders it and whether or not it is mounted. */
export function toolEditorLabel(id: string): string {
  const meta = wallHandleOwning(id)?.surfaceMeta(id);
  return meta ? String(meta.params?.toolTarget ?? meta.title) : 'Unsaved Tool';
}

export async function decideEditorClose(choice: 'save' | 'discard' | 'cancel'): Promise<void> {
  const current = prompt;
  if (!current || current.saving) return;
  if (choice === 'save') {
    // Only a cancel or a newer prompt replaces this one while it saves.
    const busy = { ...current, saving: true, error: undefined };
    prompt = busy; emit();
    try {
      for (const { id } of current.items) {
        await saveEditor(id);
        if (prompt !== busy) return;
      }
      if (current.items.some(({ id }) => getToolDirty(id) === true)) throw new Error(NEWER_EDITS);
    } catch (error) {
      if (prompt !== busy) return;
      prompt = { ...current, saving: false, error: messageOf(error) }; emit(); return;
    }
  }
  finish(choice !== 'cancel');
}
