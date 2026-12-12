import type { OpenHandler, OpenHandlersResponse } from 'dor/commands/types';
import { SURFACE_CONTROL_METHODS, TOOL_CONTROL_METHODS } from 'dor/protocol';
import type { ExternalLinkSource } from '../../lib/external-link-confirmation';
import { getPlatform } from '../../lib/platform';
import { requestDorControl } from '../../lib/platform/dor-control-dispatch';
import { auxParentOf } from '../../lib/aux-terminal';
import { wallHandleOwning } from './wall-handles';

/**
 * A confirmed `file:` link, opened as the `dor open` its originating Session
 * would run (`docs/specs/dor-tool.md` -> Terminal links): the picker's
 * `tool.openHandlers` candidates, then a `surface.tool` launch.
 */
export type FileLinkSource = Required<ExternalLinkSource>;

/** The source a confirmed file link opens from, or why it cannot open. */
export function fileLinkSource(source: ExternalLinkSource | undefined): FileLinkSource | string {
  if (!getPlatform().toolControl) return 'This host cannot open local files.';
  if (!source?.cwd) return 'The originating terminal or file directory is unavailable.';
  return { surfaceId: source.surfaceId, cwd: source.cwd };
}

export async function fileLinkViewers(uri: string, source: FileLinkSource): Promise<OpenHandler[]> {
  const response = await control<OpenHandlersResponse>(source, TOOL_CONTROL_METHODS.openHandlers, { target: uri, cwd: source.cwd });
  return response.handlers;
}

/** Opens `uri` with `tool`, or by default dispatch when it is undefined. */
export async function openFileLink(uri: string, source: FileLinkSource, tool: string | undefined): Promise<void> {
  await control(source, SURFACE_CONTROL_METHODS.tool, { file: uri, surface: linkAnchor(source), cwd: source.cwd, ...(tool ? { tool } : {}) });
}

/** A confirmed http(s) link, opened as the `dor webview` its originating Session would run. */
export async function openWebLink(uri: string, source: ExternalLinkSource): Promise<void> {
  await control(source, SURFACE_CONTROL_METHODS.webview, { url: uri, surface: linkAnchor(source) });
}

// A closed caller must not fall back to the active Workspace. Only the
// placement uses the parent. The request keeps its actual caller.
function linkAnchor(source: ExternalLinkSource): string {
  const id = auxParentOf(source.surfaceId) ?? source.surfaceId;
  if (!wallHandleOwning(id)) throw new Error('The originating terminal is no longer available.');
  return id;
}

function control<T>(source: ExternalLinkSource, method: string, params: Record<string, unknown>): Promise<T> {
  return requestDorControl<T>('confirmed-link', { surfaceId: source.surfaceId, method, params }, 'The link could not be opened.',
    // Confirming the printed URI chooses a viewer; the resolved file still
    // needs the terminal-link gate if that viewer would run its scripts.
    { terminalLink: method === SURFACE_CONTROL_METHODS.tool });
}
