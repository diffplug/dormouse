// Browser-safe: the website playground's dor prints with these.
import { CONTROL_CHARACTERS, FORMAT_CHARACTERS } from './shell-quote.js';
import type { ToolListEntry, ToolSurfaceResponse, VersionMetadata } from './types.js';

const TERMINAL_CONTROLS = new RegExp(`[${CONTROL_CHARACTERS}]`, 'g');
const CONTROL_OR_FORMAT = new RegExp(`[${CONTROL_CHARACTERS}${FORMAT_CHARACTERS}]`, 'gu');
/** What `JSON.stringify` leaves unescaped of the set above: it escapes C0. */
const JSON_UNESCAPED = new RegExp(`[\\x7f-\\x9f${FORMAT_CHARACTERS}]`, 'gu');
/** Per UTF-16 unit, so a tag character's pair still parses back from JSON. */
export const escapeControl = (char: string) => char.split('').map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');

/** The one spelling of a `dor` error line, shared by every path that prints one. */
export function errorLine(message: string): string {
  return `Error: ${message}`;
}

/** Repo text relayed by the host, bound for a terminal: C0, DEL, and C1
 *  controls become `\u` escapes, so the text cannot drive the terminal. */
export function printable(text: string): string {
  return text.replace(TERMINAL_CONTROLS, escapeControl);
}

/** `printable` for text a person reads to decide whether to run something —
 *  Tool configuration and the consent dialogs: format characters that reorder
 *  or hide text become `\u` escapes too, so what shows is what is there. */
export function printableExact(text: string): string {
  return text.replace(CONTROL_OR_FORMAT, escapeControl);
}

/** The same controls removed rather than escaped. */
export function stripControls(text: string): string {
  return text.replace(TERMINAL_CONTROLS, '');
}

export function renderJson(payload: unknown): string {
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/** `renderJson` for repo text: `JSON.stringify` escapes only C0, so DEL, C1,
 *  and format characters are escaped too, which leaves the parsed value
 *  unchanged. */
export function renderPrintableJson(payload: unknown): string {
  return renderJson(payload).replace(JSON_UNESCAPED, escapeControl);
}

/** `renderPrintableJson` on one line, unindented. */
export function renderPrintableJsonLine(payload: unknown): string {
  return `${JSON.stringify(payload).replace(JSON_UNESCAPED, escapeControl)}\n`;
}

/** What `dor tool` and `dor open` print for the host's answer. Its command and
 *  cwd come from repo config, so every output escapes controls and format
 *  characters. */
export function renderToolResponse(response: ToolSurfaceResponse, json: boolean): string {
  if (json) {
    return renderPrintableJson({
      status: response.status,
      command_state: response.commandState,
      surface_id: response.surfaceId,
      command: response.command,
      cwd: response.cwd,
      minimized: response.minimized,
      key: response.key,
    });
  }
  return `${printableExact(`${response.status} ${response.surfaceId}  [${response.commandState}]  ${JSON.stringify(response.command)}`)}\n`;
}

/** A listed Tool's command as `dor tool --list` and its picker show it: a
 *  string quoted, an argument list as JSON, or why a broken import has none. */
export const toolRunText = (tool: ToolListEntry) => (tool.broken === undefined
  ? printableExact(JSON.stringify(tool.run))
  : `[broken: ${printableExact(tool.broken)}]`);

/** The tags `dor tool --list` and its picker show after a Tool's command. */
export function toolTags(tool: ToolListEntry): string[] {
  return [
    // A broken import has no command to describe.
    ...(tool.broken === undefined ? [`[${tool.render}]`, `[port ${tool.port}]`, ...(tool.keyed ? ['[keyed]'] : [])] : []),
    ...(tool.shadowed ? ['[shadowed]'] : []),
    ...(tool.from === undefined ? [] : [`[from ${printableExact(tool.from)}]`]),
  ];
}

export const approvalTag = (approved: boolean) => (approved ? '[approved]' : '[not approved]');

// The prerelease-style build tag: `<version>+<N>` when the build carries commits
// past the version tag, `<version>+?` when the count is unknown, else just
// `<version>`. Settings → About shows the same tag.
export function buildTag(metadata: VersionMetadata): string {
  if (metadata.commitsSinceVersion === null) return `${metadata.version}+?`;
  return metadata.commitsSinceVersion > 0
    ? `${metadata.version}+${metadata.commitsSinceVersion}`
    : metadata.version;
}

export function renderVersion(metadata: VersionMetadata): string {
  const tag = buildTag(metadata);
  const suffix = tag === metadata.version ? '' : ` (${tag})`;
  return `dor ${metadata.version} [${metadata.commit}]${suffix}\n`;
}

export function renderVersionJson(metadata: VersionMetadata): string {
  return renderJson({
    version: metadata.version,
    commit: metadata.commit,
    commits_since_version: metadata.commitsSinceVersion,
    build: buildTag(metadata),
  });
}
