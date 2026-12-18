import { buildCommand } from '@stricli/core';
import { commandError } from './errors.js';
import { setSurfaceRefusal, SURFACE_VIEWS } from './types.js';
import type { Command, DorCommandContext, SetSurfaceRequest, SurfaceView, WorkspaceScopedFlags } from './types.js';
import { printable, renderPrintableJson, requireControlClient, stringParser, workspaceFlag, workspaceParam, writeStdout } from './shared.js';
import { surfaceTarget } from './chat.js';

interface SetFlags extends WorkspaceScopedFlags {
  readonly view?: SurfaceView;
  readonly focus?: boolean;
  readonly title?: string;
  readonly todo?: 'on' | 'off';
  readonly ringing?: 'off';
  readonly preview?: 'off';
  readonly json?: boolean;
}

const SET_USAGE = '<surface>... [--view paned|zoomed|minimized] [--focus] [--title text] [--todo on|off] [--ringing off] [--preview off] [--workspace ref] [--json]';

export const setCommand: Command = {
  name: 'set',
  helpPatches: [
    { scope: 'root', findReplace: ['  dor set [--view paned|zoomed|minimized]<TO-EOL>', `  dor set ${SET_USAGE}\n`] },
  ],
  command: buildCommand<SetFlags, string[], DorCommandContext>({
    docs: {
      brief: 'Set the view, focus, title, TODO, alert, or preview of surfaces.',
      customUsage: [SET_USAGE],
      fullDescription: `Sets properties of existing Surfaces. Property names and values are the ones dor list prints: view, title, todo, ringing, and preview.

--view minimized turns a pane into a Door without moving focus, and refuses the focused Surface. --view paned restores a Door where it was, without taking focus, or unzooms a zoomed pane. --view zoomed requires --focus: zoom belongs to the focused pane.

--focus reveals the Surface and enters it, as --focus does on the commands that create Surfaces. --focus, --view zoomed, and --title take one Surface.

--title renames a terminal or Tool Surface as its header's rename does; it cannot be empty. --todo sets the TODO. --ringing off dismisses the alert, leaving a TODO as the a key does. --preview off keeps the Workspace's preview slot open as an ordinary Tool.

A property already set is left as it is. Nothing changes unless every Surface and property is valid. Every Surface must be in one Workspace: the first one's, or --workspace's.

Examples:
  dor set surface:5 --view minimized
  dor set surface:5 --view paned
  dor set surface:5 --view zoomed --focus
  dor set surface:3 surface:4 --view minimized --todo off

Text output:
  set surface:5  view=minimized

JSON output:
  {
    "status": "set",
    "surfaces": [{ "surface_id": "surface:5", "view": "minimized" }]
  }`,
    },
    parameters: {
      flags: {
        view: { kind: 'enum', values: SURFACE_VIEWS, brief: 'Show the Surface as a pane, a Door, or zoomed.', optional: true },
        focus: { kind: 'boolean', brief: 'Reveal the Surface and enter it.', optional: true, withNegated: false },
        title: { kind: 'parsed', parse: stringParser, brief: 'Rename a terminal or Tool Surface.', optional: true, placeholder: 'text' },
        todo: { kind: 'enum', values: ['on', 'off'], brief: 'Set or clear the TODO.', optional: true },
        ringing: { kind: 'enum', values: ['off'], brief: 'Dismiss the alert.', optional: true },
        preview: { kind: 'enum', values: ['off'], brief: 'Keep the preview slot open.', optional: true },
        json: { kind: 'boolean', brief: 'Print a JSON result or error object.', optional: true, withNegated: false },
        workspace: workspaceFlag,
      },
      positional: { kind: 'array', minimum: 1, parameter: { parse: stringParser, brief: 'Surfaces to set.', placeholder: 'surface' } },
    },
    func: async function(flags, ...surfaces) {
      const request: SetSurfaceRequest = {
        surfaces,
        focus: flags.focus === true,
        ...(flags.view === undefined ? {} : { view: flags.view }),
        ...(flags.title === undefined ? {} : { title: flags.title }),
        ...(flags.todo === undefined ? {} : { todo: flags.todo === 'on' }),
        ...(flags.ringing === undefined ? {} : { ringing: false as const }),
        ...(flags.preview === undefined ? {} : { preview: false as const }),
        ...workspaceParam(flags.workspace),
      };
      const refused = setSurfaceRefusal(request);
      if (refused) return new Error(refused);
      const client = requireControlClient(this.options);
      if (client instanceof Error) return client;
      try {
        const resolved = { ...request, surfaces: await Promise.all(surfaces.map((surface) => surfaceTarget(surface, this.options, client))) };
        const { status, surfaceIds } = await client.setSurface(resolved);
        // Each Surface the host set, with the properties asked of it.
        const { view, todo, ringing, preview } = request;
        const title = request.title?.trim();
        const focused = request.focus || undefined;
        if (flags.json) {
          return writeStdout(this, renderPrintableJson({
            status,
            surfaces: surfaceIds.map((id) => ({ surface_id: id, view, focused, title, todo, ringing, preview })),
          }));
        }
        const properties = [
          ...(view === undefined ? [] : [`view=${view}`]),
          ...(focused ? ['focused'] : []),
          ...(todo === undefined ? [] : [`todo=${todo ? 'on' : 'off'}`]),
          ...(ringing === undefined ? [] : ['ringing=off']),
          ...(preview === undefined ? [] : ['preview=off']),
          ...(title === undefined ? [] : [`title=${printable(JSON.stringify(title))}`]),
        ];
        writeStdout(this, surfaceIds.map((id) => [`${status} ${id}`, ...properties].join('  ') + '\n').join(''));
      } catch (error) { return commandError(error); }
    },
  }),
};
