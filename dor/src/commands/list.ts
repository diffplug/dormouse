/**
 * `dor list` — the unified Surface listing. Replaces the old cmux-shaped
 * `list-panes` / `list-pane-surfaces` and folds in the identity dump that
 * `dor identify` used to print (caller / focused pointers + host block).
 *
 * Lists every Surface in the current Workspace, including minimized ones, and
 * optionally each terminal's listening ports (`--ports` / `--port`). It also
 * owns every cross-Workspace read: `--workspace` narrows to one, `--all` groups
 * every Workspace's Surfaces, and `--workspaces` is the overview
 * (`docs/specs/dor-cli.md` → "dor workspace" owns the mutation half).
 */

import { buildCommand, type FlagParametersForType } from '@stricli/core';
import { commandError } from './errors.js';
import { cwdPathsEqual } from './cwd.js';
import type {
  CliOptions,
  Command,
  DorCommandContext,
  ListSurfacesResponse,
  ListWorkspacesResponse,
  Surface,
  SurfaceKind,
  SurfacePort,
  SurfaceProgram,
  SurfaceSize,
  SurfaceView,
  WorkspaceRow,
  WorkspaceScopedFlags,
} from './types.js';
import { hasBrowser, hasTerminal, SURFACE_KINDS, SURFACE_VIEWS } from './types.js';
import {
  callerWorkingDirectory,
  cwdParser,
  parsePositiveInt,
  printable,
  renderPrintableJson,
  requireControlClient,
  stringParser,
  workspaceFlag,
  workspaceParam,
  windowRefParser,
  writeStdout,
} from './shared.js';

interface ListFlags extends WorkspaceScopedFlags {
  readonly all?: boolean;
  readonly command?: string;
  readonly cwd?: string;
  readonly json?: boolean;
  readonly kind?: SurfaceKind;
  readonly port?: number;
  readonly ports?: boolean;
  readonly view?: SurfaceView;
  readonly workspaces?: boolean;
  readonly window?: string;
}

const FULL_DESCRIPTION = `Lists every Surface in the current Workspace — terminals and browser Surfaces, including minimized ones (view "minimized").

Text output starts with the layout line: layout, then the Workspace's panes as a layout expression, the grammar dor arrange takes (minimized Surfaces are not in it, and zoom does not change it). Filters never remove it. Then one row per Surface: a * marks the focused Surface, then its id (surface:<n>, the handle every command takes), kind, render mode ("-" for terminals), view with its size (a terminal's columns x rows, else its pane in CSS pixels, as 640x480px; the size the layout settles at, even mid-animation; none when minimized), location (cwd for terminals, URL for browser Surfaces), and title. Trailing tags: (you) for the calling terminal, [ringing], [todo], its program status ([blocked: permission|question|auth] or [blocked], [error], or [done] as its program reports over OSC 7501; [working 75%] or [working] while it reports work, while OSC 9;4 progress runs, or while a known coding agent paints output), [awaited] while a dor await is parked on it, [preview] for the Workspace's preview slot (dor open --preview), and listening ports with --ports.

--ports adds each terminal's listening TCP ports. Each listing costs the host one scan of its process table and listening sockets, so it is opt-in; remote sessions report none.

--port <number> filters to terminal Surfaces listening on that port. It implies the same opt-in port scan as --ports, includes port details in JSON, and shows port tags in text output.

Filters are ANDed. --command is an exact match against the running command line reported by shell integration, which JSON rows carry as command_line (command is its short label). --cwd resolves to an absolute path like dor ensure --cwd, relative to the invoking shell's PWD when available.

JSON output (--json) gives each row its id, has_terminal (a PTY), and has_browser (a browser renderer) — gate on those, not on kind, so a Surface that has both still matches — and the preview slot's row adds preview: true. A paned or zoomed row adds size: { cols, rows } for a terminal, else { width, height } in CSS pixels. Each row's program is that status ({ state, kind, progress }, state one of blocked, error, done, or working), or null when it shows none. A named Tool's row adds tool_name and tool_scope (project, user, or builtin), and a project or user Tool's adds tool_origin.file, the dormouse.yml that declares it; an imported user Tool's adds tool_origin.imported_by, the user file importing it, and tool_origin.entry, its name in tool_origin.file when that differs. It adds top-level caller_surface_id and focused_surface_id — the calling and focused Surfaces, null when neither is in the list — plus workspace_id, window_ref, layout (the layout line's expression), and a host block (app, workspace, cli_js_path, node_path): the identity dump dor identify used to print.

--workspace <ref> lists another Workspace instead, in this window or another: its id workspace:<id> or workspace-name:<name>, which resolves only when exactly one Workspace carries that name. Bare references are refused. --window <ref> lists another window's Surfaces or Workspaces (window:main, window:ws-2).

--all lists every Workspace of this Window, grouped under a Workspace header tagged [sidebar] for the Window's pinned sidebar and [shown] while on screen, then its layout line — every Workspace keeps both, including one holding nothing and one the filters emptied. Ids are unique across the groups, and a row from another Workspace is targeted by its id as it stands. Only the active Workspace's selection carries the focus marker; each JSON row adds workspace_id, and the payload adds a workspaces array, each with its layout, plus caller_workspace_id/focused_workspace_id.

--workspaces prints the Workspace overview instead of any Surface: one row per Workspace with the active marker, its name, [sidebar] for the Window's pinned sidebar, [shown] while on screen, [ringing]/[todo] when any member Surface is, and [attention N] for the number owing it. It takes --json and --window, and no other flag.

Text output:
  layout  surface:1 50% | surface:2 50%
  * surface:1  terminal  -                         paned 118x52     /Users/me/projects/site  pnpm dev  :5173
    surface:2  browser   agent-browser-screencast  paned 640x480px  http://localhost:5173    Vite App

  workspace:1  agent  [sidebar]  [shown]  [active]
    layout  surface:1
    * surface:1  terminal  -  paned 118x52  /Users/me/projects/site  claude

  * workspace:1  agent  [sidebar]  [shown]
    workspace:2  site   [shown]  [ringing]  [attention 1]`;

const LIST_USAGE = [
  `[--workspace ref|--all] [--window ref] [--kind ${SURFACE_KINDS.join('|')}] [--view ${SURFACE_VIEWS.join('|')}] [--command text] [--cwd path] [--port number] [--ports] [--json]`,
  '--workspaces [--window ref] [--json]',
];

export const listCommand: Command = {
  name: 'list',
  helpPatches: [
    { scope: 'root', findReplace: ['  dor list [--all]<TO-EOL>', LIST_USAGE.map(usage => `  dor list ${usage}\n`).join('')] },
  ],
  command: buildListCommand(),
};

function buildListCommand(): Command['command'] {
  const flags: FlagParametersForType<ListFlags, DorCommandContext> = {
    all: {
      kind: 'boolean',
      brief: 'List every Workspace, grouped by a Workspace header.',
      optional: true,
      withNegated: false,
    },
    command: {
      kind: 'parsed',
      parse: stringParser,
      brief: 'Exact running command to match.',
      optional: true,
      placeholder: 'text',
    },
    cwd: {
      kind: 'parsed',
      parse: cwdParser,
      brief: 'Working directory to match.',
      optional: true,
      placeholder: 'path',
    },
    json: { kind: 'boolean', brief: 'Print a JSON result or error object.', optional: true, withNegated: false },
    kind: {
      kind: 'parsed',
      parse: parseSurfaceKind,
      brief: 'Surface kind to show.',
      optional: true,
      placeholder: SURFACE_KINDS.join('|'),
    },
    port: {
      kind: 'parsed',
      parse: parsePort,
      brief: 'Show terminal Surfaces listening on this TCP port.',
      optional: true,
      placeholder: 'number',
    },
    ports: {
      kind: 'boolean',
      brief: "Include each terminal's listening ports.",
      optional: true,
      withNegated: false,
    },
    view: {
      kind: 'parsed',
      parse: parseSurfaceView,
      brief: 'Surface view to show.',
      optional: true,
      placeholder: SURFACE_VIEWS.join('|'),
    },
    workspace: workspaceFlag,
    workspaces: {
      kind: 'boolean',
      brief: 'Print the Workspace overview instead of Surfaces.',
      optional: true,
      withNegated: false,
    },
    window: {
      kind: 'parsed',
      parse: windowRefParser,
      brief: "Another window to list, by its window:<label> reference (window:main, window:ws-2).",
      optional: true,
      placeholder: 'ref',
    },
  };

  return buildCommand<ListFlags, [], DorCommandContext>({
    docs: {
      brief: 'List Dormouse Surfaces.',
      customUsage: LIST_USAGE,
      fullDescription: FULL_DESCRIPTION,
    },
    parameters: { flags },
    func(flags) {
      return runListCommand(flags, this);
    },
  });
}

async function runListCommand(
  flags: ListFlags,
  context: DorCommandContext,
): Promise<void | Error> {
  const scoping = checkScopeFlags(flags);
  if (!scoping.ok) return new Error(scoping.message);

  const client = requireControlClient(context.options);
  if (client instanceof Error) return client;

  try {
    if (flags.workspaces === true) {
      const overview = await client.listWorkspaces(flags.window === undefined ? {} : { window: flags.window });
      writeStdout(context, flags.json === true
        ? renderWorkspacesJson(overview)
        : renderWorkspacesText(overview));
      return undefined;
    }
    const includePorts = flags.ports === true || flags.port !== undefined;
    const response = await client.listSurfaces({
      includePorts,
      ...(flags.all === true ? { scope: 'all' as const } : {}),
      ...workspaceParam(flags.workspace),
      ...(flags.window === undefined ? {} : { window: flags.window }),
    });
    const env = context.options.env ?? {};
    const filtered = applyListFilters(response, flags, context.options);
    const stdout = flags.json === true
      ? renderListJson(filtered, env, includePorts)
      : renderListText(filtered, env, includePorts);
    writeStdout(context, stdout);
    return undefined;
  } catch (error) {
    return commandError(error);
  }
}

/** The only flags the Workspace overview takes — an allowlist, so a flag added
 *  to this command is refused there until it is named here. */
const WORKSPACES_FLAGS: ReadonlySet<keyof ListFlags> = new Set(['json', 'window', 'workspaces']);

/** A flag as the user typed it, from the name stricli parsed it into. */
function flagSpelling(name: string): string {
  return `--${name.replace(/[A-Z]/g, (upper) => `-${upper.toLowerCase()}`)}`;
}

/** The three container flags name one scope between them, and the overview is a
 *  different listing rather than a filter on this one. */
function checkScopeFlags(flags: ListFlags): { ok: true } | { ok: false; message: string } {
  if (flags.all === true && flags.workspace !== undefined) {
    return { ok: false, message: '--all and --workspace are mutually exclusive' };
  }
  if (flags.workspaces === true) {
    const others = (Object.keys(flags) as Array<keyof ListFlags>)
      .filter((name) => flags[name] !== undefined && !WORKSPACES_FLAGS.has(name))
      .map((name) => flagSpelling(name))
      .sort();
    if (others.length > 0) {
      return { ok: false, message: `dor list --workspaces takes only --json and --window, not ${others.join(', ')}` };
    }
  }
  return { ok: true };
}

// Display predicates applied to the host's full surface projection. Cheap by
// construction: `--port` is the only filter here that needs host data beyond the
// projection, and it pays for it by opting into the port scan up in the caller.
function applyListFilters(
  response: ListSurfacesResponse,
  flags: ListFlags,
  options: CliOptions,
): ListSurfacesResponse {
  const cwd = flags.cwd === undefined ? undefined : callerWorkingDirectory(flags.cwd, options);
  return {
    ...response,
    surfaces: response.surfaces.filter((surface) => (
      (flags.kind === undefined || surface.kind === flags.kind) &&
      (flags.view === undefined || surface.view === flags.view) &&
      (flags.command === undefined || surface.commandLine === flags.command) &&
      (cwd === undefined || cwdPathsEqual(surface.cwd, cwd)) &&
      (flags.port === undefined || (surface.ports ?? []).some((port) => port.port === flags.port))
    )),
  };
}

// Titles, locations, commands, and Workspace names carry PTY, page, and repo
// text, so every listing escapes C0, DEL, and C1 before it reaches a terminal.
function surfaceLocation(surface: Surface): string {
  return printable(surface.cwd ?? surface.url ?? '');
}

/**
 * Rows for one Workspace, or every group under its Workspace header when the
 * answer spans them (`--all`). Column widths are computed across every row, so
 * the groups line up with each other.
 */
function renderListText(
  response: ListSurfacesResponse,
  env: Record<string, string | undefined>,
  includePorts: boolean,
): string {
  const rows = surfaceRows(response, env, includePorts);
  if (!response.workspaces) {
    const lines = [...layoutLine(response.layout), ...rows];
    return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
  }

  // Every row of a `--all` answer carries the Workspace it came from
  // (`GroupedSurface`), so a group is its own rows in response order. **Every
  // Workspace keeps its header**, even one no row survived: the listing says
  // which Workspaces there are, and the JSON payload lists them all either way.
  const groups = response.workspaces.map((workspace) => [
    `${workspace.id}  ${printable(workspace.name)}${tagTrailer(placementTags(workspace))}${workspace.active ? '  [active]' : ''}`,
    ...layoutLine(workspace.layout).map((line) => `  ${line}`),
    ...response.surfaces.flatMap((surface, index) => (
      surface.workspaceId === workspace.id ? [`  ${rows[index]}`] : []
    )),
  ].join('\n'));
  return groups.length === 0 ? '' : `${groups.join('\n\n')}\n`;
}

/** The layout expression's line, which filters never remove; none from a host
 *  that reports no layout. */
function layoutLine(layout: string | undefined): string[] {
  return layout === undefined ? [] : [`layout  ${printable(layout)}`];
}

/** A laid-out Surface's size: a terminal's grid (`118x52`), else its pane's
 *  CSS pixels (`640x480px`). */
function sizeText(size: SurfaceSize | undefined): string {
  if (!size) return '';
  return 'cols' in size ? ` ${size.cols}x${size.rows}` : ` ${size.width}x${size.height}px`;
}

/** The trailing tag block both listings share: two spaces before each tag. */
function tagTrailer(tags: string[]): string {
  return tags.length > 0 ? `  ${tags.join('  ')}` : '';
}

/** The attention tags a Surface row and a Workspace row spell the same way. */
function attentionTags(row: { ringing: boolean; todo: boolean }): string[] {
  return [...(row.ringing ? ['[ringing]'] : []), ...(row.todo ? ['[todo]'] : [])];
}

/** Where a Workspace sits on screen (`docs/specs/layout.md` → "Sidebar"). */
function placementTags(row: { sidebar: boolean; shown: boolean }): string[] {
  return [...(row.sidebar ? ['[sidebar]'] : []), ...(row.shown ? ['[shown]'] : [])];
}

/** The program-status tag: `[blocked: permission]`, `[working 75%]`, `[done]`. */
function programTags(program: SurfaceProgram | null): string[] {
  if (!program) return [];
  const { state, kind, progress } = program;
  if (state === 'blocked' && kind) return [`[blocked: ${kind}]`];
  if (state === 'working' && progress !== null) return [`[working ${progress}%]`];
  return [`[${state}]`];
}

/** One text row per Surface, in response order, sharing one set of columns. */
function surfaceRows(
  response: ListSurfacesResponse,
  env: Record<string, string | undefined>,
  includePorts: boolean,
): string[] {
  const surfaces = response.surfaces;
  if (surfaces.length === 0) return [];

  const callerId = env.DORMOUSE_SURFACE_ID;
  const locations = surfaces.map(surfaceLocation);
  const renderModes = surfaces.map((surface) => surface.renderMode ?? '-');
  const idWidth = Math.max(...surfaces.map((surface) => surface.id.length));
  const kindWidth = Math.max(...surfaces.map((surface) => surface.kind.length));
  const renderModeWidth = Math.max(...renderModes.map((renderMode) => renderMode.length));
  const views = surfaces.map((surface) => `${surface.view}${sizeText(surface.size)}`);
  const viewWidth = Math.max(...views.map((view) => view.length));
  const locationWidth = Math.max(...locations.map((location) => location.length));

  const lines = surfaces.map((surface, index) => {
    const marker = surface.focused ? '*' : ' ';
    const id = surface.id.padEnd(idWidth);
    const kind = surface.kind.padEnd(kindWidth);
    const renderMode = renderModes[index].padEnd(renderModeWidth);
    const view = views[index].padEnd(viewWidth);
    const location = locations[index].padEnd(locationWidth);

    const tags = [
      ...(callerId !== undefined && surface.id === callerId ? ['(you)'] : []),
      ...attentionTags(surface),
      ...programTags(surface.program ?? null),
      ...(surface.awaited ? ['[awaited]'] : []),
      ...(surface.preview ? ['[preview]'] : []),
      ...(includePorts && surface.ports && surface.ports.length > 0
        ? [surface.ports.map((port) => `:${port.port}`).join(' ')]
        : []),
    ];

    return `${marker} ${id}  ${kind}  ${renderMode}  ${view}  ${location}  ${printable(surface.title)}${tagTrailer(tags)}`.trimEnd();
  });

  return lines;
}

/** The Workspace overview (`dor list --workspaces`). */
function renderWorkspacesText(response: ListWorkspacesResponse): string {
  const rows = response.workspaces;
  if (rows.length === 0) return '';
  const idWidth = Math.max(...rows.map((row) => row.id.length));
  const names = rows.map((row) => printable(row.name));
  const nameWidth = Math.max(...names.map((name) => name.length));
  const lines = rows.map((row, index) => {
    const tags = [
      ...placementTags(row),
      ...attentionTags(row),
      ...(row.count > 0 ? [`[attention ${row.count}]`] : []),
    ];
    return `${row.active ? '*' : ' '} ${row.id.padEnd(idWidth)}  ${names[index].padEnd(nameWidth)}${tagTrailer(tags)}`.trimEnd();
  });
  return `${lines.join('\n')}\n`;
}

function renderWorkspacesJson(response: ListWorkspacesResponse): string {
  return renderPrintableJson({
    workspaces: response.workspaces.map(renderWorkspaceJson),
    window_ref: response.windowRef,
  });
}

function renderWorkspaceJson(row: WorkspaceRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    auto: row.auto,
    active: row.active,
    sidebar: row.sidebar,
    shown: row.shown,
    ringing: row.ringing,
    todo: row.todo,
    count: row.count,
    ...(row.layout !== undefined ? { layout: row.layout } : {}),
  };
}

function renderListJson(
  response: ListSurfacesResponse,
  env: Record<string, string | undefined>,
  includePorts: boolean,
): string {
  const callerId = env.DORMOUSE_SURFACE_ID;
  const caller = response.surfaces.find((surface) => surface.id === callerId) ?? null;
  const focused = response.surfaces.find((surface) => surface.focused) ?? null;

  const payload = {
    surfaces: response.surfaces.map((surface) => renderSurfaceJson(surface, includePorts)),
    caller_surface_id: caller?.id ?? null,
    focused_surface_id: focused?.id ?? null,
    window_ref: response.windowRef,
    workspace_id: response.workspaceId,
    ...(response.workspaces ? {} : { layout: response.layout ?? null }),
    // Under `--all`, which Workspace holds the caller and the focused Surface.
    ...(response.workspaces ? {
      caller_workspace_id: caller?.workspaceId ?? null,
      focused_workspace_id: focused?.workspaceId ?? null,
      workspaces: response.workspaces.map(renderWorkspaceJson),
    } : {}),
    host: {
      app: env.DORMOUSE_HOST ?? null,
      workspace: env.DORMOUSE_HOST_WORKSPACE ?? null,
      cli_js_path: env.DORMOUSE_CLI_JS ?? null,
      node_path: env.DORMOUSE_NODE ?? null,
    },
  };
  return renderPrintableJson(payload);
}

function renderSurfaceJson(
  surface: Surface,
  includePorts: boolean,
): Record<string, unknown> {
  return {
    id: surface.id,
    kind: surface.kind,
    // Derived at the JSON boundary: a kind *is* a capability set, so these are a
    // pure function of kind and are not carried as wire state.
    has_terminal: hasTerminal(surface.kind),
    has_browser: hasBrowser(surface.kind),
    render_mode: surface.renderMode,
    view: surface.view,
    ...(surface.size ? { size: surface.size } : {}),
    title: surface.title,
    focused: surface.focused,
    cwd: surface.cwd,
    activity: surface.activity,
    ...(surface.exitCode !== undefined ? { exit_code: surface.exitCode } : {}),
    command: surface.command,
    command_line: surface.commandLine ?? null,
    url: surface.url,
    ringing: surface.ringing,
    todo: surface.todo,
    awaited: surface.awaited,
    program: surface.program ?? null,
    ...(surface.preview ? { preview: true } : {}),
    ...(surface.toolName !== undefined ? { tool_name: surface.toolName } : {}),
    ...(surface.toolScope !== undefined ? { tool_scope: surface.toolScope } : {}),
    ...(surface.toolOrigin ? { tool_origin: { file: surface.toolOrigin.file, entry: surface.toolOrigin.entry, imported_by: surface.toolOrigin.importedBy } } : {}),
    ...(includePorts && hasTerminal(surface.kind)
      ? { ports: (surface.ports ?? []).map(renderPortJson) }
      : {}),
    // Only a cross-Workspace listing carries it; within one Workspace the
    // top-level `workspace_id` already says which.
    ...(surface.workspaceId ? { workspace_id: surface.workspaceId } : {}),
  };
}

function renderPortJson(port: SurfacePort): Record<string, unknown> {
  return {
    family: port.family,
    address: port.address,
    port: port.port,
    pid: port.pid,
    ...(port.processName ? { process_name: port.processName } : {}),
  };
}

function parseSurfaceKind(value: string): SurfaceKind {
  const kind = SURFACE_KINDS.find((candidate) => candidate === value);
  if (kind) return kind;
  throw new SyntaxError(`invalid --kind '${value}'`);
}

function parseSurfaceView(value: string): SurfaceView {
  const view = SURFACE_VIEWS.find((candidate) => candidate === value);
  if (view) return view;
  throw new SyntaxError(`invalid --view '${value}'`);
}

function parsePort(value: string): number {
  return parsePositiveInt(value, '--port', 65535);
}
