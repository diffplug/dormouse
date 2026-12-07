import { messageOf } from './errors';
import { getToolDirty, getToolDirtyRevision, recordToolDirty } from './tool-dirty-store';
import { getToolSaveEndpoint } from './tool-announce-store';
import { getPlatformOrNull } from './platform/current';
import { wallHandleOwning } from '../components/wall/wall-handles';

const listeners = new Set<() => void>();
/** `userGesture`: the user's own close raised it, so its choices answer their
 *  numbers and Save takes the focus. A Tool's own navigation can raise it too. */
export type EditorClosePrompt = { items: readonly { id: string; label: string }[]; saving: boolean; userGesture: boolean; error?: string };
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

export function withToolEditorConsent(id: string, action: () => void): void {
  if (getToolDirty(id) !== true) { action(); return; }
  void confirmToolEditorsClose([id]).then(allowed => { if (allowed) action(); });
}

/** False cancels the destructive action. Discard is permission for that action
 * only: it never declares an unsaved document clean. */
export function confirmToolEditorsClose(ids: readonly string[], userGesture = false): Promise<boolean> {
  const dirty = ids.filter(id => getToolDirty(id) === true);
  if (!dirty.length) return Promise.resolve(true);
  if (prompt) return Promise.resolve(false);
  prompt = { items: dirty.map(id => ({ id, label: toolEditorLabel(id) })), saving: false, userGesture };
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
  const endpoint = getToolSaveEndpoint(id);
  const platform = getPlatformOrNull();
  if (!endpoint || !platform?.saveTool) throw new Error('Save this Tool in its own view, then try closing again.');
  const revision = getToolDirtyRevision(id);
  const result = await platform.saveTool({ id, ...endpoint });
  // HTTP and OSC arrive independently. A clean reply cannot acknowledge edits
  // reported since the request began, even if the dirty bit never toggled.
  const dirty = result.saved ? false : result.dirty;
  const newerDirty = getToolDirty(id) === true && getToolDirtyRevision(id) !== revision;
  if (dirty !== undefined && getToolSaveEndpoint(id) === endpoint && (dirty || !newerDirty)) recordToolDirty(id, dirty);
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
