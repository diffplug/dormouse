/**
 * The `toolControl` wire shapes (`docs/specs/dor-tool.md`).
 *
 * Their own module, like `iframe-proxy-types.ts`: the webview, both adapters,
 * and the Node host all reference them, and the Node side must not drag
 * `lib/src/host` (and its `yaml` dependency) into a browser bundle.
 */

import type { BrowserViewportConfig, BrowserViewportSetting } from 'dor-lib-common/browser-viewports';
import { hasShellInputControls } from 'dor/commands/shell-quote';
import { openPortRequestTimeoutMs } from './types';
import { isRecord } from '../is-record';
import type { ToolSaveReply } from '@dor-tools/api/osc';
import type { OpenHandlersRequest, OpenHandlersResponse, ToolListRequest, ToolListResponse, ToolOrigin } from 'dor/commands/types';

export type ToolHostRequest =
  /** `preview` selects a matching rule's `preview:` handler (`dor open --preview`). */
  | { op: 'open'; target: string; cwd: string; tool?: string; preview?: boolean }
  | { op: 'lookup'; name: string; cwd: string; args?: string[]; global?: boolean }
  | { op: 'trust'; kind: 'upstream' | 'folder'; projectRoot: string }
  | { op: 'browser-config'; cwd: string }
  | ({ op: 'list' } & ToolListRequest)
  | ({ op: 'open-handlers' } & OpenHandlersRequest)
  /** Improve Dormouse's note for `date` (YYYY-MM-DD), created unless it exists. */
  | { op: 'note'; date: string }
  /** The folder holding the user `dormouse.yml`, created unless it exists. */
  | { op: 'user-dir' };

/** Which authority declared a Tool, namespacing its dedupe key and persisted
 *  `scope`. Project Tools carry none. `docs/specs/dor-tool.md` -> Identity and
 *  dedupe. */
export type ToolKeyScope = 'user' | 'builtin';
export const isToolKeyScope = (value: unknown): value is ToolKeyScope => value === 'user' || value === 'builtin';

/** Where a tool's browser renders once it serves. `iframe` frames the page;
 *  `agent-browser-screencast` and `playwright-screencast` drive a real browser,
 *  which is what makes a tool agent-drivable (`docs/specs/dor-tool.md`). The repo
 *  declares it rather than the tool: which renderer suits a tool is a Dormouse-
 *  side judgement, not something the tool knows about itself. The only render
 *  modes a Tool Surface ever takes, so the Display modal and the Wall's swap
 *  consult it too. */
export type ToolRender = 'iframe' | 'agent-browser-screencast' | 'playwright-screencast';
export const TOOL_RENDERS: readonly ToolRender[] = ['iframe', 'agent-browser-screencast', 'playwright-screencast'];
export const isToolRender = (value: unknown): value is ToolRender => (TOOL_RENDERS as readonly unknown[]).includes(value);

/** Result of resolving a tool name. `ok` carries the rendered dedupe key: the
 *  host owns `$HERE`, so the webview never sees a template.
 *
 *  The `ok` and `untrusted` arms carry the parsed file's `warnings`, so a
 *  config lint reaches the caller on the path it hits first — an untrusted
 *  repo's `pending` answer — and not only on a later already-trusted run
 *  (`docs/specs/dor-tool.md` -> Declaring tools). */
export type ToolLookupResult =
  | { status: 'no-file' }
  | { status: 'unknown-tool'; projectRoot: string; path: string; names: string[] }
  | {
      status: 'untrusted';
      projectRoot: string;
      path: string;
      name: string;
      run: string | readonly string[];
      /** Canonical upstream URL, or null when there is no resolvable remote. */
      upstreamUrl: string | null;
      warnings: string[];
    }
  | { status: 'error'; message: string }
  | {
      status: 'ok';
      projectRoot: string;
      path: string;
      name: string;
      run: string | readonly string[];
      /** Renderer for the tool's browser once it serves; 'iframe' by default. */
      render: ToolRender;
      viewport?: BrowserViewportSetting;
      scope?: ToolKeyScope;
      /** How to pick the port to frame absent an announcement; 'announced' by
       *  default, meaning nothing is framed without OSC 367. */
      port: 'announced' | 'auto';
      key: string[] | null;
      warnings: string[];
      /** The canonical absolute path the Surface records as its target: an
       *  `open` lookup's file, or a named lookup's `$TARGET`; unset for a named
       *  Tool that takes none (`docs/specs/dor-tool.md` -> Declaring tools). */
      target?: string;
    } & Partial<Omit<ToolOrigin, 'file'>>;

/** A resolved Tool's origin: the `path` its lookup answered, and an import's
 *  `entry` and `importedBy`, unless a built-in answered, which no
 *  `dormouse.yml` declares, or the origin is one no reader accepts. */
export function toolOriginOf(lookup: { scope?: ToolKeyScope; path: string; entry?: string; importedBy?: string }): ToolOrigin | undefined {
  return lookup.scope === 'builtin' ? undefined : readToolOrigin({ file: lookup.path, entry: lookup.entry, importedBy: lookup.importedBy });
}

/** Held to what a persisted target is held to. */
const isRecordedText = (value: unknown): value is string => typeof value === 'string' && !hasShellInputControls(value);
/** Recorded text that is an absolute path. */
const isRecordedPath = (value: unknown) => isRecordedText(value) && /^(?:[\\/]|[A-Za-z]:[\\/])/.test(value);

/** The one check of an origin. */
export const isToolOrigin = (value: unknown): value is ToolOrigin => isRecord(value) && isRecordedPath(value.file)
  && (value.importedBy === undefined || isRecordedPath(value.importedBy))
  && (value.entry === undefined || (value.importedBy !== undefined && isRecordedText(value.entry)));

/** An origin's own fields, and nothing else an untrusted record carried; none
 *  for a value that fails the check. */
export const readToolOrigin = (value: unknown): ToolOrigin | undefined =>
  isToolOrigin(value) ? { file: value.file, entry: value.entry, importedBy: value.importedBy } : undefined;

/** What a `dor tool` or `dor open` caller passed: the directory it resolved the
 *  Tool from and ran it in, and the arguments after a named Tool's name. A
 *  launch that Tool output, a page, or a terminal link asked for has none. */
export interface ToolLaunch { cwd: string; args?: string[] }

/** The one check of a launch record. */
export const isToolLaunch = (value: unknown): value is ToolLaunch => isRecord(value) && isRecordedPath(value.cwd)
  && (value.args === undefined || (Array.isArray(value.args) && value.args.every(isRecordedText)));

/** A launch record's own fields, its empty arguments dropped; none for a value that fails the check. */
export const readToolLaunch = (value: unknown): ToolLaunch | undefined =>
  isToolLaunch(value) ? { cwd: value.cwd, ...(value.args?.length ? { args: [...value.args] } : {}) } : undefined;

export type ToolControlResult =
  | ToolLookupResult
  | { status: 'trust-recorded' }
  | { status: 'browser-config'; config: BrowserViewportConfig }
  | { status: 'list'; listing: ToolListResponse }
  | { status: 'open-handlers'; handlers: OpenHandlersResponse }
  | { status: 'note'; path: string }
  | { status: 'user-dir'; path: string };

/** `mintToolLaunch` on the `toolControl` wire: a one-time launch id for the
 *  Tool run the host is about to type into Session `id` to run `command`,
 *  answered by its PTY's owner (`ToolRunKeys`), never by the Tool host, with
 *  the shell that PTY started; `launch` is null for no live PTY. */
export interface ToolLaunchRequest { op: 'launch'; id: string; command: string }
export interface MintedLaunch { launch: string; shell?: string }
export type ToolLaunchResult = MintedLaunch | { launch: null };

/** The launch a `ToolLaunchRequest` answered, else null. */
export const launchOf = (result: unknown): MintedLaunch | null =>
  isRecord(result) && typeof result.launch === 'string'
    ? { launch: result.launch, ...(typeof result.shell === 'string' ? { shell: result.shell } : {}) }
    : null;

/** The `saveTool` request: the Session whose Tool to save, the port it
 *  announced, and its announced `save` path. The host re-checks all three before any request. */
export interface ToolSaveRequest { id: string; port: number; path: string }

/** Saved, or why not. `dirty` is the Tool's own answer when it gave a valid
 *  one, which the renderer records at once. */
export type ToolSaveResult = { saved: true } | { saved: false; error: string; dirty?: boolean };

/** A Tool's reply, as `parseToolSaveReply` read it, as the result the host answers. */
export const toolSaveResult = (reply: ToolSaveReply): ToolSaveResult => reply.error !== undefined ? { saved: false, error: reply.error, dirty: reply.dirty }
  : reply.dirty ? { saved: false, error: 'The Tool still reports unsaved changes.', dirty: true } : { saved: true };

/** The host's whole-exchange deadline for a Tool's save reply. */
export const TOOL_SAVE_TIMEOUT_MS = 15_000;
/** How long a webview waits for the host's save answer, so the host's reason
 *  arrives first. Standalone's Rust bridge waits as long (`open_ports_many_timeout` plus the exchange and IPC). */
export const TOOL_SAVE_BRIDGE_TIMEOUT_MS = openPortRequestTimeoutMs(1) + TOOL_SAVE_TIMEOUT_MS + 5_000;
export const TOOL_SAVE_UNANSWERED: ToolSaveResult = { saved: false, error: 'The host did not answer the save request.' };
