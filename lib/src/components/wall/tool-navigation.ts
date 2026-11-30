import { readFrameMessage, readToolViewPosition, type HostMessage, type ToolViewPosition } from 'dor-tools-lib/protocol';
import { SURFACE_CONTROL_METHODS } from 'dor/protocol';
import { parseRenderMode } from 'dor-lib-common/browser-providers';
import { builtinHandler, fileViewerFormat, runsOwnScript } from 'dor-tools-builtin/file-viewer-format';
import { getPlatform } from '../../lib/platform';
import { dispatchDorControlRequest } from '../../lib/platform/dor-control-dispatch';
import { browserBindingFromParams, toolScopeFromParams } from './browser-surface';
import type { ToolKeyScope } from '../../lib/platform/tool-types';

/** `scope` picks the route that re-resolves `handler`: a project Tool by a
 * named lookup under its project's grant, a user Tool or built-in through open
 * dispatch. */
export interface ToolLocation { target: string; handler?: string; scope: ToolKeyScope | 'project'; cwd: string; position?: ToolViewPosition }
export interface ToolHistory { entries: readonly ToolLocation[]; index: number }
export interface ToolViewRequest { token: string; position: ToolViewPosition }

/** In leaf params so it follows live transfers and moves. The persistence
 * projection explicitly removes it. No file contents or capability URLs. */
export function toolHistory(params: Record<string, unknown> | undefined): ToolHistory | null {
  const value = params?.toolHistory as ToolHistory | undefined;
  return value && Array.isArray(value.entries) && Number.isInteger(value.index) && value.index >= 0 && value.index < value.entries.length ? value : null;
}

/** Whether the Surface has somewhere to go Back or Forward to. */
export function hasToolHistory(params: Record<string, unknown> | undefined): boolean {
  return (toolHistory(params)?.entries.length ?? 0) > 1;
}

/** A document navigation or its reading-position restore is under way. */
export function toolNavigationPending(params: Record<string, unknown> | undefined): boolean {
  return !!(params?.toolNavigating || params?.toolViewRequest);
}

/** The `open` handler name a Tool's scope and result `name` stand for. */
export function toolHandlerName(scope: unknown, name: unknown): string | undefined {
  if (typeof name !== 'string') return undefined;
  return scope === 'builtin' ? builtinHandler('kind', name)?.tool : name;
}

/**
 * Whether a document or terminal link's open of `target`, resolved to the handler
 * `scope` and `name` name, waits for the user to confirm it in host UI: the target is a
 * format whose built-in preview runs the file's own script, and the handler is
 * not a built-in that shows it inertly. A user or repository Tool given such a
 * file is assumed to render it too. A link may climb with `..` to anywhere on
 * disk under any link text, so the page cannot be the one that asks.
 */
export function linkOpenNeedsConfirmation(scope: unknown, name: unknown, target: string): boolean {
  const format = fileViewerFormat(target);
  if (!format || !runsOwnScript(format)) return false;
  const handler = toolHandlerName(scope, name);
  return handler !== 'builtin:code' && handler !== 'builtin:folder';
}

export function toolLocation(params: Record<string, unknown>, cwd: string): ToolLocation | null {
  if (typeof params.toolTarget !== 'string') return null;
  return { target: params.toolTarget, handler: toolHandlerName(params.toolScope, params.toolName), scope: toolScopeFromParams(params) ?? 'project', cwd };
}

export function commitToolHistory(previous: ToolHistory | null, current: ToolLocation, next: ToolLocation, index?: number): ToolHistory {
  const entries = previous ? [...previous.entries] : [current];
  const at = previous?.index ?? 0;
  entries[at] = current;
  if (index !== undefined) {
    entries[index] = next;
    return { entries, index };
  }
  entries.splice(at + 1, entries.length, next);
  // Bound session memory even for an indefinitely browsing Tool.
  const kept = entries.slice(-100);
  return { entries: kept, index: kept.length - 1 };
}

export function requestToolHistory(id: string, direction: 'back' | 'forward'): void {
  dispatchDorControlRequest({ requestId: `tool-history-${crypto.randomUUID()}`, surfaceId: id, method: SURFACE_CONTROL_METHODS.tool,
    params: { history: direction, disposition: 'current' } }, () => {});
}

/** The built-in Markdown editor is the one page exposing a reading position. */
export function hasToolView(params: Record<string, unknown> | undefined): boolean {
  return params?.toolScope === 'builtin' && params.toolName === 'file' && typeof params.toolTarget === 'string'
    && !!builtinHandler('kind', 'file')?.format(params.toolTarget)?.markdown;
}

/** Iframe and automation transports share the page's bounded reading-state
 * implementation. No arbitrary script crosses the platform boundary. */
export async function toolView(id: string, params: Record<string, unknown>, position?: ToolViewPosition): Promise<ToolViewPosition | undefined> {
  if (!hasToolView(params)) return undefined;
  const { provider } = parseRenderMode(params.renderMode);
  if (!provider) {
    const answer = frameView(id, position);
    if (!answer) throw new Error('The document is still loading.');
    return answer;
  }
  const binding = browserBindingFromParams(params);
  const platform = getPlatform();
  if (!binding || !platform.browser) throw new Error('The document is still loading.');
  const answer = await platform.browser({ provider, binding, op: 'tool-view', ...(position === undefined ? {} : { position }) });
  if (!answer.ok) throw new Error(answer.error ?? 'Reading position unavailable.');
  return readToolViewPosition(answer.position) ?? undefined;
}

/** The live reading-position channel per Tool; `ready` once its frame has answered. */
type View = { ready: boolean; ask(position?: ToolViewPosition): Promise<ToolViewPosition | undefined> };
const views = new Map<string, View>();
function frameView(id: string, position?: ToolViewPosition): Promise<ToolViewPosition | undefined> | null {
  const view = views.get(id);
  return view?.ready ? view.ask(position) : null;
}

/** Connect the reading-position channel (`dor-tools-lib/protocol`) to a
 * Tool's own frame and origin. A per-mount nonce rejects a reply to another
 * mount's request. */
export function connectToolView(id: string, frame: HTMLIFrameElement, origin: string): () => void {
  const connection = crypto.randomUUID();
  let nextRequest = 0;
  const pending = new Map<string, { resolve(position: ToolViewPosition | undefined): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  const send = (message: HostMessage) => frame.contentWindow?.postMessage(message, origin);
  const connect = () => send({ dorTool: 1, kind: 'connect', connection });
  const view: View = { ready: false, ask: position => new Promise((resolve, reject) => {
    const request = String(++nextRequest);
    const timer = setTimeout(() => { pending.delete(request); reject(new Error('The editor did not answer the reading-position request.')); }, 10000);
    pending.set(request, { resolve, reject, timer });
    send(position === undefined ? { dorTool: 1, kind: 'view-read', connection, request } : { dorTool: 1, kind: 'view-apply', connection, request, position });
  }) };
  views.set(id, view);
  const receive = (event: MessageEvent) => {
    const data = readFrameMessage(event.data);
    if (views.get(id) !== view || event.source !== frame.contentWindow || event.origin !== origin || data?.connection !== connection) return;
    if (data.kind === 'ready') { view.ready = true; return; }
    const waiting = pending.get(data.request);
    if (!waiting) return;
    pending.delete(data.request); clearTimeout(waiting.timer);
    if (data.error !== undefined) waiting.reject(new Error(data.error)); else waiting.resolve(data.position);
  };
  window.addEventListener('message', receive);
  frame.addEventListener('load', connect);
  connect();
  return () => {
    if (views.get(id) === view) views.delete(id);
    window.removeEventListener('message', receive);
    frame.removeEventListener('load', connect);
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error('The editor disconnected.')); }
  };
}
