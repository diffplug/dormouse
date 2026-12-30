/** Private `surface.kill` command wiring and confirmation validation. */

import { buildCommand } from '@stricli/core';
import { commandError } from './errors.js';
import type {
  Command,
  DorCommandContext,
  WorkspaceScopedFlags,
} from './types.js';
import {
  renderJson,
  requireControlClient,
  stringParser,
  workspaceFlag,
  workspaceParam,
  writeStdout,
} from './shared.js';
import { surfaceTarget } from './chat.js';

interface KillFlags extends WorkspaceScopedFlags {
  readonly confirmDangerously?: boolean;
  readonly confirmIfRead?: string;
  readonly json?: boolean;
}

export const killCommand: Command = {
  name: 'kill',
  helpPatches: [
    {
      scope: 'root',
      findReplace: [
        '  dor kill [--confirm-dangerously] [--confirm-if-read text] [--json]<TO-EOL>',
        '  dor kill <surface> [--confirm-if-read text|--confirm-dangerously] [--json] [--workspace ref]\n',
      ],
    },
  ],
  command: buildCommand<KillFlags, [string], DorCommandContext>({
    docs: {
      brief: 'Kill a surface.',
      customUsage: ['<surface> [--confirm-if-read text|--confirm-dangerously] [--json] [--workspace ref]'],
      fullDescription: `Kills a surface. One confirmation mode is required.

--confirm-if-read kills only if dor read <surface> would return visible text containing the provided text. The text must contain at least 4 non-whitespace characters. Join a value that starts with "-" to the flag (--confirm-if-read=--watch).

--confirm-dangerously kills without further confirmation. Use only when automation has already validated the target.

Text output:
  killed surface:3

JSON output:
  {
    "status": "killed",
    "surface_id": "..."
  }`,
    },
    parameters: {
      flags: {
        confirmDangerously: { kind: 'boolean', brief: 'Kill without further confirmation.', optional: true, withNegated: false },
        confirmIfRead: { kind: 'parsed', parse: stringParser, brief: 'Kill only if dor read contains this text.', optional: true, placeholder: 'text' },
        json: { kind: 'boolean', brief: 'Print a JSON result or error object.', optional: true, withNegated: false },
        workspace: workspaceFlag,
      },
      positional: {
        kind: 'tuple',
        parameters: [
          { parse: stringParser, brief: 'Surface to kill.', placeholder: 'surface' },
        ],
      },
    },
    async func(flags, surface) {
      const { confirmDangerously, confirmIfRead } = flags;
      if ((confirmDangerously === true) === (confirmIfRead !== undefined)) {
        return new Error('dor kill requires exactly one confirmation mode');
      }
      const text = confirmIfRead?.trim() ?? '';
      if (!confirmDangerously && text.replace(/\s/g, '').length < 4) {
        return new Error('dor kill --confirm-if-read requires at least 4 non-whitespace characters');
      }
      const client = requireControlClient(this.options);
      if (client instanceof Error) return client;

      try {
        const { status, surfaceId } = await client.killSurface({
          confirmation: confirmDangerously ? { mode: 'dangerously' } : { mode: 'if-read', text },
          surface: await surfaceTarget(surface, this.options, client), ...workspaceParam(flags.workspace),
        });
        writeStdout(this, flags.json ? renderJson({ status, surface_id: surfaceId }) : `${status} ${surfaceId}\n`);
      } catch (error) { return commandError(error); }
    },
  }),
};
