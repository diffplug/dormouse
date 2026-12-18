/**
 * `dor workspace` — the Workspace mutation verbs (`workspace.*` control
 * methods). Enumeration lives in `dor list` alone (`--workspaces` for the
 * overview, `--all` for every Workspace's Surfaces), so this command never
 * grows a `list`.
 *
 * One command with a leading action rather than a route map, as `dor app` is
 * too: the generated help — one page per top-level command — is what the
 * published CLI reference renders (`docs/specs/website-docs.md`).
 */

import { buildCommand } from '@stricli/core';
import { commandError } from './errors.js';
import type {
  Command,
  ControlClient,
  DorCommandContext,
  WorkspaceMutationResponse,
} from './types.js';
import {
  parseNonNegativeInt,
  printable,
  renderPrintableJson,
  requireControlClient,
  stringParser,
  workspaceRefParser,
  windowRefParser,
  writeStdout,
} from './shared.js';

interface WorkspaceFlags {
  readonly force?: boolean;
  readonly json?: boolean;
  readonly window?: string;
  readonly newWindow?: boolean;
  readonly index?: number;
  readonly dangerouslyDestroyIframePageState?: boolean;
  readonly auto?: boolean;
}

/** One action of `dor workspace`: how it is spelled in help, what argument
 *  count it takes and what to say when the count is wrong, and the verb it
 *  calls. Enumerated once so help, parsing, and dispatch cannot drift. */
interface WorkspaceActionSpec {
  /** The arguments and flags after the action name, as help prints them. */
  usage: string;
  accepts: (args: string[], flags: WorkspaceFlags) => boolean;
  arityError: string;
  run: (client: ControlClient, args: string[], flags: WorkspaceFlags) => Promise<WorkspaceMutationResponse>;
}

const ACTIONS = {
  new: {
    usage: '[name] [--json]',
    accepts: (args) => args.length <= 1,
    arityError: 'dor workspace new takes an optional name',
    run: (client, args) => client.newWorkspace(args[0] === undefined ? {} : { name: args[0] }),
  },
  rename: {
    usage: '<workspace> <name>|--auto [--json]',
    accepts: (args, flags) => args.length === (flags.auto === true ? 1 : 2),
    arityError: 'dor workspace rename takes a workspace and a name, or a workspace and --auto',
    run: (client, args, flags) => client.renameWorkspace(flags.auto === true
      ? { workspace: args[0], auto: true }
      : { workspace: args[0], name: args[1] }),
  },
  close: {
    usage: '<workspace> [--force] [--json]',
    accepts: (args) => args.length === 1,
    arityError: 'dor workspace close takes one workspace',
    run: (client, args, flags) => client.closeWorkspace({ workspace: args[0], force: flags.force === true }),
  },
  switch: {
    usage: '<workspace> [--json]',
    accepts: (args) => args.length === 1,
    arityError: 'dor workspace switch takes one workspace',
    run: (client, args) => client.switchWorkspace({ workspace: args[0] }),
  },
  move: {
    usage: '<workspace> [--window <ref>|--new-window] [--index <n>] [--dangerously-destroy-iframe-page-state] [--json]',
    accepts: (args) => args.length === 1,
    arityError: 'dor workspace move takes one workspace',
    run: (client, args, flags) => client.moveWorkspace({
      workspace: args[0],
      ...(flags.newWindow ? { toWindow: 'new' } : flags.window === undefined ? {} : { toWindow: flags.window }),
      ...(flags.index === undefined ? {} : { index: flags.index }),
      dangerouslyDestroyIframePageState: flags.dangerouslyDestroyIframePageState === true,
    }),
  },
} as const satisfies Record<string, WorkspaceActionSpec>;

type WorkspaceAction = keyof typeof ACTIONS;

const ACTION_NAMES = Object.keys(ACTIONS) as WorkspaceAction[];
const USAGE = ACTION_NAMES.map((name) => `${name} ${ACTIONS[name].usage}`);

export const workspaceCommand: Command = {
  name: 'workspace',
  helpPatches: [
    {
      // stricli renders one usage line per command in root help; the
      // actions collapse to the shape they share.
      scope: 'root',
      findReplace: [
        '  dor workspace [--force] [--json] [--new-window] [--window ref] [--index n] [--dangerously-destroy-iframe-page-state] [--auto]<TO-EOL>',
        `  dor workspace ${ACTION_NAMES.join('|')} [args...] [flags...]\n`,
      ],
    },
  ],
  command: buildCommand<WorkspaceFlags, string[], DorCommandContext>({
    docs: {
      brief: 'Create, rename, close, switch, or move Workspaces.',
      customUsage: USAGE,
      fullDescription: `To move a single Surface between Workspaces, use dor move.

Manages this Window's Workspaces. Listing them is dor list --workspaces (the overview) and dor list --all (every Workspace's Surfaces); this command only mutates.

A <workspace> target is its id workspace:<n> — a number that a strip reorder or a move between windows never changes — or workspace-name:<name>, which resolves only when exactly one Workspace carries that name and otherwise fails listing the candidates. Bare references are refused; the name after workspace-name: is literal, including digits and whitespace. A target in another window is routed there.

new creates a Workspace in the background and prints its id: it never moves the user to it. Use dor workspace switch to activate one. Without a name, the Workspace is auto-named: after its terminals' most common git repository and branch ("dormouse @ main"), else their most common directory, and "Workspace N" until one reports a directory. An auto-name follows the terminals, so a script should target the Workspace by its number.

rename sets a name the Workspace keeps; rename --auto hands it back to auto-naming and prints the outgoing name, since the derived one is computed afterwards.

close kills every Surface in the Workspace. It refuses — raising no confirmation, because the caller is a command rather than someone watching the Wall — when the Workspace holds a Surface the user has typed into or a running command; --force closes it anyway. Closing the last remaining Workspace replaces it with a fresh one.

move puts a Workspace in another window (--window window:<label>, or --new-window to tear it out into its own) and/or at a strip position (--index <n>, 0-based; with --window, a position in that window's strip). Nothing is killed: its terminals travel whole. "moved" is printed only once the target window has adopted the Workspace; one it hands back (it closed mid-transfer, or never answered) is an error naming the reason, and the Workspace stays where it was. The one thing a move between windows cannot carry is a plain iframe's page state — the document cannot leave its webview, so the iframe reopens at its saved URL — and the move is refused when the Workspace holds one unless --dangerously-destroy-iframe-page-state is passed. Agent-browser Surfaces are not affected.

Text output:
  created workspace:2 "build"
  closed workspace:2 "build"
  moved workspace:2 "build"

JSON output:
  {
    "status": "created",
    "workspace_id": "workspace:2",
    "name": "build"
  }`,
    },
    parameters: {
      flags: {
        force: { kind: 'boolean', brief: 'Close even when the Workspace holds Surfaces Reopen cannot restore.', optional: true, withNegated: false },
        json: { kind: 'boolean', brief: 'Print a JSON result or error object.', optional: true, withNegated: false },
        newWindow: { kind: 'boolean', brief: 'move: create a new destination Window.', optional: true, withNegated: false },
        window: { kind: 'parsed', parse: windowRefParser, brief: 'move: destination window:<label> reference.', optional: true, placeholder: 'ref' },
        index: { kind: 'parsed', parse: (value) => parseNonNegativeInt(value, '--index'), brief: 'move: the 0-based strip position to move to.', optional: true, placeholder: 'n' },
        dangerouslyDestroyIframePageState: { kind: 'boolean', brief: 'move: accept losing every iframe Surface\'s page state.', optional: true, withNegated: false },
        auto: { kind: 'boolean', brief: 'rename: return to the name derived from its terminals.', optional: true, withNegated: false },
      },
      positional: {
        kind: 'array',
        minimum: 0,
        parameter: { parse: stringParser, brief: 'Action, then its arguments.', placeholder: 'args' },
      },
    },
    async func(flags, ...args) {
      const verb = ACTION_NAMES.find(candidate => candidate === args[0]);
      if (!verb) {
        // The one wrong guess worth answering by name: enumeration lives in dor list.
        if (args[0] === 'list') return new Error('dor list --workspaces prints the Workspace overview; dor workspace only mutates');
        return new Error(args[0] === undefined
          ? `dor workspace requires an action: ${ACTION_NAMES.join(', ')}`
          : `unknown dor workspace action '${args[0]}' (expected ${ACTION_NAMES.join(', ')})`);
      }
      const action = ACTIONS[verb];
      const rest = args.slice(1);
      if (!action.accepts(rest, flags)) return new Error(action.arityError);
      if (flags.auto && verb !== 'rename') return new Error('--auto applies only to dor workspace rename');
      if (flags.force && verb !== 'close') return new Error('--force applies only to dor workspace close');
      if (verb !== 'move') {
        if (flags.newWindow) return new Error('--new-window applies only to dor workspace move');
        if (flags.window !== undefined) return new Error('--window applies only to dor workspace move');
        if (flags.index !== undefined) return new Error('--index applies only to dor workspace move');
        if (flags.dangerouslyDestroyIframePageState) return new Error('--dangerously-destroy-iframe-page-state applies only to dor workspace move');
      } else if (flags.window === undefined && !flags.newWindow && flags.index === undefined) {
        return new Error('dor workspace move needs --window, --new-window, or --index');
      }

      if (flags.newWindow && flags.window !== undefined) return new Error('--new-window and --window are mutually exclusive');
      if (verb !== 'new') {
        try { workspaceRefParser(rest[0]); }
        catch (error) { return commandError(error); }
      }

      const client = requireControlClient(this.options);
      if (client instanceof Error) return client;

      try {
        const { status, workspaceId, name } = await action.run(client, rest, flags);
        // Workspace names can come from a repo or remote shell.
        writeStdout(this, flags.json
          ? renderPrintableJson({ status, workspace_id: workspaceId, name })
          : `${status} ${workspaceId} ${printable(JSON.stringify(name))}\n`);
      } catch (error) { return commandError(error); }
    },
  }),
};
