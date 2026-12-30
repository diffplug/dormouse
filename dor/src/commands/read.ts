/** Private `surface.read` command wiring and response rendering. */

import { buildCommand } from '@stricli/core';
import { commandError } from './errors.js';
import type {
  Command,
  DorCommandContext,
  WorkspaceScopedFlags,
} from './types.js';
import {
  parsePositiveInt,
  renderJson,
  requireControlClient,
  stringParser,
  workspaceFlag,
  workspaceParam,
  writeStdout,
} from './shared.js';
import { surfaceTarget } from './chat.js';

interface ReadFlags extends WorkspaceScopedFlags {
  readonly json?: boolean;
  readonly lines?: number;
  readonly scrollback?: boolean;
}

export const readCommand: Command = {
  name: 'read',
  helpPatches: [
    {
      scope: 'root',
      findReplace: [
        '  dor read [--json] [--lines count] [--scrollback]<TO-EOL>',
        '  dor read <surface> [--json] [--lines count] [--scrollback] [--workspace ref]\n',
      ],
    },
  ],
  command: buildCommand<ReadFlags, [string], DorCommandContext>({
    docs: {
      brief: 'Read terminal text from a surface.',
      customUsage: ['<surface> [--json] [--lines count] [--scrollback] [--workspace ref]'],
      fullDescription: `Reads the visible screen text from the target terminal surface. Use --scrollback to include terminal history, and --lines to limit how much text is returned.

Text mode prints terminal text directly.

JSON output:
  {
    "workspace_id": "workspace:1",
    "surface_id": "...",
    "text": "..."
  }`,
    },
    parameters: {
      flags: {
        json: { kind: 'boolean', brief: 'Print a JSON result or error object.', optional: true, withNegated: false },
        lines: { kind: 'parsed', parse: (input: string) => parsePositiveInt(input, '--lines'), brief: 'Maximum number of lines to return.', optional: true, placeholder: 'count' },
        scrollback: { kind: 'boolean', brief: 'Include terminal scrollback/history instead of only the visible screen.', optional: true, withNegated: false },
        workspace: workspaceFlag,
      },
      positional: {
        kind: 'tuple',
        parameters: [
          { parse: stringParser, brief: 'Surface to read.', placeholder: 'surface' },
        ],
      },
    },
    async func(flags, surface) {
      const client = requireControlClient(this.options);
      if (client instanceof Error) return client;

      try {
        const { workspaceId, surfaceId, text } = await client.readSurface({
          ...(flags.lines !== undefined ? { lines: flags.lines } : {}),
          scrollback: flags.scrollback === true,
          surface: await surfaceTarget(surface, this.options, client),
          ...workspaceParam(flags.workspace),
        });
        // Restore the stripped newline so the next shell prompt starts on its own line.
        writeStdout(this, flags.json
          ? renderJson({ workspace_id: workspaceId, surface_id: surfaceId, text })
          : `${text}\n`);
      } catch (error) { return commandError(error); }
    },
  }),
};
