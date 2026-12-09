import { buildCommand } from '@stricli/core';
import { parseLayout } from 'dor-lib-common/layout-expression';
import { commandError } from './errors.js';
import type { ArrangeSurfacesResponse, Command, DorCommandContext, WorkspaceScopedFlags } from './types.js';
import { printable, renderJson, requireControlClient, workspaceFlag, workspaceParam, writeStdout } from './shared.js';

interface ArrangeFlags extends WorkspaceScopedFlags {
  readonly minimizeOthers?: boolean;
  readonly json?: boolean;
}

const ARRANGE_USAGE = '<layout> [--minimize-others] [--workspace ref] [--json]';

export const arrangeCommand: Command = {
  name: 'arrange',
  helpPatches: [
    { scope: 'root', findReplace: ['  dor arrange [--minimize-others]<TO-EOL>', `  dor arrange ${ARRANGE_USAGE}\n`] },
  ],
  command: buildCommand<ArrangeFlags, [string], DorCommandContext>({
    docs: {
      brief: "Rearrange this workspace's panes.",
      customUsage: [ARRANGE_USAGE],
      fullDescription: `Rearranges this Workspace's panes in one step to a layout expression, the form dor list prints on its layout line. Quote it: | is a shell pipe.

  a | b          a and b side by side, left to right
  a / b          a stacked above b
  a 70% | b      a takes 70% (shares are whole percentages, 1-99); operands without one divide what is left; shares on every operand must add up to 100
  (a / b) | c    parentheses nest; | and / never mix at one level without them

Operands are Surface handles (surface:3, surface:self, surface:focused) and at most one rest: every paned Surface you did not name, kept as it is arranged now, as one block. A named minimized Surface is restored into its place.

Every paned Surface must be placed: name it, add rest, or pass --minimize-others to minimize the ones you did not name. The focused Surface is never minimized. Focus, selection, and zoom stay as they are.

Examples:
  dor arrange 'rest | surface:5'                one pane, full height, on the right half
  dor arrange 'rest | (surface:5 / surface:7)'  two panes stacked on the right
  dor arrange 'rest 70% / surface:5 30%'        a full-width strip along the bottom
  dor arrange 'surface:2 | surface:1'           swap two panes: reorder the operands
  dor arrange 'surface:1 30% | surface:2 70%'   resize them: change the percentages
  dor arrange 'surface:1 | surface:2' --minimize-others
                                                just these two; the others minimized

Text output (minimized and restored lines only when they name something):
  arranged  surface:1 50% | (surface:3 60% / surface:4 40%) 50%
  minimized surface:9
  restored  surface:4

JSON output: status, layout, and the minimized and restored Surface ids.`,
    },
    parameters: {
      flags: {
        minimizeOthers: { kind: 'boolean', brief: 'Minimize every paned Surface the layout does not name.', optional: true, withNegated: false },
        json: { kind: 'boolean', brief: 'Print a JSON result or error object.', optional: true, withNegated: false },
        workspace: workspaceFlag,
      },
      positional: { kind: 'tuple', parameters: [{ parse: layoutParser, brief: 'Layout expression.', placeholder: 'layout' }] },
    },
    func: async function(flags, layout) {
      const client = requireControlClient(this.options);
      if (client instanceof Error) return client;
      try {
        const result = await client.arrangeSurfaces({ layout, minimizeOthers: flags.minimizeOthers === true, ...workspaceParam(flags.workspace) });
        writeStdout(this, renderArrangeResponse(result, flags.json === true));
      } catch (error) { return commandError(error); }
    },
  }),
};

/** Fails a typo without a round trip; the host parses again and decides. */
function layoutParser(layout: string): string {
  const parsed = parseLayout(layout);
  if (!parsed.ok) throw new SyntaxError(parsed.message);
  return layout;
}

function renderArrangeResponse(result: ArrangeSurfacesResponse, json: boolean): string {
  if (json) return renderJson({ status: result.status, layout: result.layout, minimized: result.minimized, restored: result.restored });
  return [
    `arranged  ${printable(result.layout)}`,
    ...(result.minimized.length > 0 ? [`minimized ${result.minimized.join(' ')}`] : []),
    ...(result.restored.length > 0 ? [`restored  ${result.restored.join(' ')}`] : []),
  ].join('\n') + '\n';
}
