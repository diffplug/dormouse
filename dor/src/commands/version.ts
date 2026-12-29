/** Render stamped build metadata for the bundled `dor` CLI. */

import { buildCommand } from '@stricli/core';
import type { Command, DorCommandContext } from './types.js';
import { renderJson, writeStdout } from './shared.js';
import { buildTag } from './terminal-text.js';

interface VersionFlags {
  readonly json?: boolean;
}

export const versionCommand: Command = {
  name: 'version',
  command: buildCommand<VersionFlags, [], DorCommandContext>({
    docs: {
      brief: 'Print the dor CLI version.',
      fullDescription: `Prints the latest released Dormouse version from CHANGELOG.md, the build commit, and a prerelease-style build suffix when the build contains commits after that version tag.

Text output:
  dor 0.11.0 [1a2b3c4d] (0.11.0+12)

JSON output:
  {
    "version": "0.11.0",
    "commit": "1a2b3c4d",
    "commits_since_version": 12,
    "build": "0.11.0+12"
  }`,
    },
    parameters: {
      flags: {
        json: { kind: 'boolean', brief: 'Print a JSON result or error object.', optional: true, withNegated: false },
      },
    },
    func({ json }) {
      const metadata = this.options.versionMetadata ?? this.options.host.versionMetadata;
      const { version, commit, commitsSinceVersion } = metadata;
      const build = buildTag(metadata);
      writeStdout(this, json
        ? renderJson({ version, commit, commits_since_version: commitsSinceVersion, build })
        : `dor ${version} [${commit}]${build === version ? '' : ` (${build})`}\n`);
    },
  }),
};
