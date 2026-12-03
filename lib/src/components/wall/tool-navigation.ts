import { SURFACE_CONTROL_METHODS } from 'dor/protocol';
import { builtinHandler, fileViewerFormat, runsOwnScript } from '@dor-tools/suite/file-viewer-format';
import { dispatchDorControlRequest } from '../../lib/platform/dor-control-dispatch';
import { toolScopeFromParams } from './browser-surface';
import type { ToolKeyScope } from '../../lib/platform/tool-types';

/** `scope` picks the route that re-resolves `handler`: a project Tool by a
 * named lookup under its project's grant, a user Tool or built-in through open
 * dispatch. `state` is the one its run kept, as JSON, as the Surface left it. */
export interface ToolLocation { target: string; handler?: string; scope: ToolKeyScope | 'project'; cwd: string; state?: string }
export interface ToolHistory { entries: readonly ToolLocation[]; index: number }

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

/** A document navigation is under way. */
export function toolNavigationPending(params: Record<string, unknown> | undefined): boolean {
  return !!params?.toolNavigating;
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

/**
 * Whether a Tool's `trusted` open of the resolved `target` stands: only for a
 * file inside the folder that Tool shows, the one place its page lists for the
 * user to pick from. The claim itself is terminal output, which can carry
 * whatever the Tool echoes, so alone it vouches for nothing.
 */
export function trustedOpenStands(toolTarget: unknown, target: string): boolean {
  if (typeof toolTarget !== 'string') return false;
  const folder = toolTarget.replace(/[\\/]+$/, '');
  return folder !== '' && target.length > folder.length + 1 && target.startsWith(folder) && /[\\/]/.test(target[folder.length]!);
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
    params: { history: direction, link: 'current' } }, () => {});
}
