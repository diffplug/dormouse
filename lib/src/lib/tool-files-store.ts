/**
 * Per-Session record of what a Tool says it has open: the latest OSC 367
 * `files` list (`docs/specs/dor-tool.md` -> Open files). Renderer-only state,
 * fed by `recordToolEvents` in `./tool-events.ts`.
 */
import type { ToolFile } from '@dor-tools/api/osc';
import { isUncOrDevicePath } from 'dor-lib-common/browser-providers';

const NONE: readonly ToolFile[] = [];
const files = new Map<string, readonly ToolFile[]>();
const listeners = new Set<() => void>();

/** Identity changes only with the list, as `useSyncExternalStore` needs. */
export function getToolFiles(id: string): readonly ToolFile[] {
  return files.get(id) ?? NONE;
}

/** Replaces the list, dropping a path that names another machine; empty forgets it. */
export function recordToolFiles(id: string, list: readonly ToolFile[]): void {
  const local = list.filter(({ path }) => !isUncOrDevicePath(path));
  if (local.length > 0) files.set(id, local);
  else if (!files.delete(id)) return;
  for (const listener of listeners) listener();
}

export function subscribeToToolFiles(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
