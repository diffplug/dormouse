import { messageOf } from './errors';
import { readFrameMessage, type FrameMessage, type HostMessage, type ToolViewPosition } from 'dor-tools-lib/protocol';
import { getToolDirty, getToolDirtyRevision, recordToolDirty } from './tool-dirty-store';
import { getToolEndpoint } from './tool-announce-store';
import { getPlatformOrNull } from './platform/current';
import { TOOL_STATE_TIMEOUT_MS, type ToolSaveResult } from './platform/tool-types';
import type { PlatformAdapter } from './platform/types';
import type { ToolEndpointKind, ToolSaveEndpoint } from './tool-save-endpoint';
import { wallHandleOwning } from '../components/wall/wall-handles';

/** The live connection per Tool; `ready` once its frame has answered. */
type Editor = { ready: boolean; save(): Promise<void>; view(position?: ToolViewPosition): Promise<ToolViewPosition | undefined> };
const editors = new Map<string, Editor>();
export function toolEditorView(id: string, position?: ToolViewPosition): Promise<ToolViewPosition | undefined> | null {
  const editor = editors.get(id);
  return editor?.ready ? editor.view(position) : null;
}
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

/** Records a reply's `dirty`, only for the run and endpoint asked. HTTP and OSC
 *  arrive independently: a clean reply cannot acknowledge edits reported since
 *  the request began (`revision`), even if the dirty bit never toggled. */
function recordReply(id: string, kind: ToolEndpointKind, endpoint: ToolSaveEndpoint, revision: number | undefined, result: ToolSaveResult): void {
  const dirty = result.saved ? false : result.dirty;
  const newerDirty = getToolDirty(id) === true && getToolDirtyRevision(id) !== revision;
  if (dirty !== undefined && getToolEndpoint(id, kind) === endpoint && (dirty || !newerDirty)) recordToolDirty(id, dirty);
}

async function askToolState(platform: PlatformAdapter, id: string, endpoint: ToolSaveEndpoint): Promise<void> {
  const revision = getToolDirtyRevision(id);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([
    platform.saveTool!({ id, ...endpoint, kind: 'state' }).catch(() => null),
    new Promise<null>(resolve => { timer = setTimeout(resolve, TOOL_STATE_TIMEOUT_MS, null); }),
  ]);
  clearTimeout(timer);
  if (result) recordReply(id, 'state', endpoint, revision, result);
}

/**
 * Before the host acts on Tools on the strength of their dirty state, asks
 * each whose launched run announced `state`, recording the answers as save
 * replies are recorded: the store can lag a report still on its way. Null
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
 *  mounted or not; otherwise a connected editor saves over the save channel. */
async function saveEditor(id: string): Promise<void> {
  if (getToolDirty(id) !== true) return;
  const endpoint = getToolEndpoint(id, 'save');
  const platform = getPlatformOrNull();
  if (!endpoint || !platform?.saveTool) {
    const editor = editors.get(id);
    if (editor?.ready) { await editor.save(); return; }
    throw new Error('Save this Tool in its own view, then try closing again.');
  }
  const revision = getToolDirtyRevision(id);
  const result = await platform.saveTool({ id, ...endpoint, kind: 'save' });
  recordReply(id, 'save', endpoint, revision, result);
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

/** Connect only the built-in editor's own frame and origin over the save
 * channel (`dor-tools-lib/protocol`). A per-mount nonce rejects late reports
 * after navigation or a preview retarget. */
export function connectToolEditor(id: string, frame: HTMLIFrameElement, origin: string): () => void {
  const connection = crypto.randomUUID();
  let nextRequest = 0;
  const pending = new Map<string, { kind: 'saved' | 'view'; resolve(message: FrameMessage): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  const send = (message: HostMessage) => frame.contentWindow?.postMessage(message, origin);
  const connect = () => send({ dorTool: 1, kind: 'connect', connection });
  const editor: Editor = { ready: false, view: position => new Promise((resolve, reject) => {
    const request = String(++nextRequest);
    const timer = setTimeout(() => { pending.delete(request); reject(new Error('The editor did not answer the reading-position request.')); }, 10000);
    pending.set(request, { kind: 'view', resolve: message => resolve(message.kind === 'view' ? message.position : undefined), reject, timer });
    send(position === undefined ? { dorTool: 1, kind: 'view-read', connection, request } : { dorTool: 1, kind: 'view-apply', connection, request, position });
  }), save: () => new Promise<void>((resolve, reject) => {
    const request = String(++nextRequest);
    const timer = setTimeout(() => { pending.delete(request); reject(new Error('The editor did not finish saving. Your file remains open.')); }, 15000);
    pending.set(request, { kind: 'saved', resolve: () => resolve(), reject, timer });
    send({ dorTool: 1, kind: 'save', connection, request });
  }) };
  editors.set(id, editor);
  const receive = (event: MessageEvent) => {
    const data = readFrameMessage(event.data);
    if (editors.get(id) !== editor || event.source !== frame.contentWindow || event.origin !== origin
      || data?.connection !== connection) return;
    if (data.kind !== 'view') {
      editor.ready = true;
      recordToolDirty(id, data.dirty);
    }
    if (data.kind === 'saved' || data.kind === 'view') {
      const waiting = pending.get(data.request);
      if (waiting && waiting.kind === data.kind) {
        pending.delete(data.request); clearTimeout(waiting.timer);
        if (data.error !== undefined) waiting.reject(new Error(data.error)); else waiting.resolve(data);
      }
    }
  };
  window.addEventListener('message', receive);
  frame.addEventListener('load', connect);
  connect();
  return () => {
    if (editors.get(id) === editor) editors.delete(id);
    window.removeEventListener('message', receive);
    frame.removeEventListener('load', connect);
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error('The editor disconnected while saving.')); }
  };
}
