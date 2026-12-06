/** `dor iframe` and `dor webview`: one URL in a browser pane, new or reused,
 *  over `surface.iframe` / `surface.webview`, with open-target resolution. */

import { buildCommand } from '@stricli/core';
import { commandError } from './errors.js';
import type {
  Command,
  ControlClient,
  DorCommandContext,
  IframeSurfaceRequest,
  IframeSurfaceResponse,
  WorkspaceScopedFlags,
} from './types.js';
import {
  focusFlag,
  focusHelp,
  focusMinimizeConflict,
  renderJson,
  requireControlClient,
  stringParser,
  workspaceFlag,
  workspaceParam,
  writeStdout,
} from './shared.js';
import {
  isSurfaceOpenTarget,
  normalizeConcreteOpenUrl,
  resolveSurfaceOpenTarget,
} from './open-target.js';

interface UrlPaneFlags extends WorkspaceScopedFlags {
  readonly focus?: boolean;
  readonly json?: boolean;
  readonly minimize?: boolean;
  readonly from?: string;
  readonly newPane?: boolean;
}

interface UrlPane {
  name: string;
  brief: string;
  /** The help's opening paragraphs. */
  purpose: string;
  /** The schemes its `<url>` form takes, in help. */
  schemes: string;
  /** When the command shows an open Surface rather than a new one, in help. */
  reuse: string;
  open(client: ControlClient, request: IframeSurfaceRequest): Promise<IframeSurfaceResponse>;
}

export const iframeCommand = urlPaneCommand({
  name: 'iframe',
  brief: 'Open a target in an iframe surface.',
  purpose: `Opens an http:// page in a high-fidelity iframe surface for a human to look at.

Agents cannot read or drive an iframe surface, and it drops the page's cookies, so logins do not work in it. For those, and for any https:// page, which the iframe refuses, use \`dor agent-browser open <url>\`; to only show a human such a page, \`dor webview <url>\` where Dormouse has webview surfaces.

A page from another machine opens only from a private network you allow, from its warning or Settings → Network; a page on the internet never does.`,
  schemes: 'http://',
  reuse: `If an iframe surface in the Workspace already shows the URL, Dormouse reveals it instead of opening another, unless --new-pane is given.`,
  open: (client, request) => client.iframeSurface(request),
});

export const webviewCommand = urlPaneCommand({
  name: 'webview',
  brief: 'Open a target in a native webview surface.',
  purpose: `Opens a page in a native webview surface: a real browser pane for a human to look at and use. The page loads at its own origin, so https:// pages and logins work in it.

Agents cannot read or drive a webview surface. To read or drive a page, use \`dor agent-browser open <url>\`.

Only the Dormouse app has webview surfaces, on macOS 14 or later and on Windows. Elsewhere the command fails before any pane opens, naming \`dor iframe <url>\` for an http:// page and \`dor agent-browser open <url>\` otherwise.`,
  schemes: 'http:// or https://',
  reuse: `A Workspace keeps one webview surface: the URL opens there as a new tab, or selects the tab already showing it, and a minimized one is revealed. With --new-pane, or when the Workspace has none, a new surface opens.`,
  open: (client, request) => client.webviewSurface(request),
});

function urlPaneCommand(pane: UrlPane): Command {
  return {
    name: pane.name,
    command: buildCommand<UrlPaneFlags, [string], DorCommandContext>({
      docs: {
        brief: pane.brief,
        fullDescription: `${pane.purpose}

${pane.reuse}

A new surface replaces the caller surface if it is an untouched terminal. Otherwise Dormouse creates a split next to the caller/focused surface.

${focusHelp({ minimize: true })}

The target is one of:
  <url>          An absolute ${pane.schemes} URL.
  host:port      A schemeless host:port, defaulted to http:// (e.g.
                 localhost:5173, box.ts.net:3000). The explicit port marks a
                 dev/infra server, which is http far more often than not.
  :<port>        Sugar for http://localhost:<port> (e.g. :5173).
  host[/path]    A schemeless hostname, defaulted to https:// (e.g.
                 example.com, www.example.com/docs), or to http:// for
                 localhost and loopback addresses.
  surface:<n>    A terminal Surface handle (surface:N, surface:self, or
                 surface:focused). Dormouse scans that terminal's
                 listening ports and opens http://localhost:<port>/; it fails if
                 the terminal owns zero or multiple ports.

Text output:
  created surface:3  "http://localhost:5173/"
  replaced surface:1  "http://localhost:5173/"
  existing surface:3  "http://localhost:5173/"

JSON output:
  {
    "status": "created",
    "surface_id": "surface:3",
    "url": "http://localhost:5173/",
    "minimized": false
  }`,
      },
      parameters: {
        flags: {
          focus: focusFlag,
          json: { kind: 'boolean', brief: 'Print a JSON result or error object.', optional: true, withNegated: false },
          minimize: { kind: 'boolean', brief: 'Create or replace the surface minimized.', optional: true, withNegated: false },
          from: { kind: 'parsed', parse: stringParser, brief: 'Surface to replace or split from.', optional: true, placeholder: 'handle' },
          newPane: { kind: 'boolean', brief: 'Open a new surface even if one could be reused.', optional: true, withNegated: false },
          workspace: workspaceFlag,
        },
        positional: {
          kind: 'tuple',
          parameters: [
            { parse: parseOpenTarget, brief: 'URL, hostname, host:port, :port, or surface handle to open.', placeholder: 'target' },
          ],
        },
      },
      async func(this: DorCommandContext, flags: UrlPaneFlags, target: string): Promise<void | Error> {
        const conflict = focusMinimizeConflict(flags);
        if (conflict) return conflict;
        const client = requireControlClient(this.options);
        if (client instanceof Error) return client;

        // A `surface:` handle is resolved to its dev-server URL by the host port scan;
        // concrete targets (URL / bare :port) were already normalized at parse time.
        let url = target;
        if (isSurfaceOpenTarget(target)) {
          const resolved = await resolveSurfaceOpenTarget(target, client, flags.workspace);
          if (resolved instanceof Error) return resolved;
          url = resolved;
        }

        try {
          const response = await pane.open(client, {
            minimized: flags.minimize === true,
            focus: flags.focus === true,
            surface: flags.from,
            url,
            ...(flags.newPane ? { newPane: true } : {}),
            ...workspaceParam(flags.workspace),
          });
          writeStdout(this, renderResponse(response, flags.json === true));
          return undefined;
        } catch (error) {
          return commandError(error);
        }
      },
    }),
  };
}

// A `surface:` handle passes through verbatim for async resolution in the func;
// every other form is normalized to a URL here so a bad target fails at parse
// time. A schemeless target gets its scheme (`normalizeConcreteOpenUrl`); only a
// non-http(s) scheme or otherwise unparseable input is rejected.
function parseOpenTarget(input: string): string {
  return isSurfaceOpenTarget(input) ? input : normalizeConcreteOpenUrl(input);
}

function renderResponse(response: IframeSurfaceResponse, json: boolean): string {
  if (json) {
    return renderJson({
      status: response.status,
      surface_id: response.surfaceId,
      url: response.url,
      minimized: response.minimized,
    });
  }

  const minimized = response.minimized ? '  [minimized]' : '';
  return `${response.status} ${response.surfaceId}${minimized}  ${JSON.stringify(response.url)}\n`;
}
