/** Playwright's native CLI with Dormouse addressing and a shared browser pane. */
import { buildCommand } from '@stricli/core';
import { BROWSER_PROVIDERS, PLAYWRIGHT_BIN_ENV, type BrowserAutomationProvider } from 'dor-lib-common/browser-providers';
import type { BrowserCliDescriptor } from './browser-cli.js';
import type { Command, DorCommandContext } from './types.js';
import { browserExitHelp, diagnosticsHelp, focusFlag, focusHelp, releaseBelow, stringParser, workspaceFlag } from './shared.js';

export const playwrightCommand: Command = {
  name: 'playwright' satisfies BrowserAutomationProvider,
  helpPatches: [
    {
      scope: 'root',
      findReplace: ['playwright [--key name] [--session name] [--surface handle]<TO-EOL>', 'playwright [--key name|--session name|--surface handle] [--from handle] [--workspace ref] [--focus] [args...]\n'],
    },
    {
      scope: 'command-usage',
      findReplace: ['playwright [--key name] [--session name] [--surface handle]<TO-EOL>', 'playwright [--key name|--session name|--surface handle] [--from handle] [--workspace ref] [--focus] [args...]\n'],
    },
  ],
  command: buildCommand<{ key?: string; session?: string; surface?: string; workspace?: string; focus?: boolean; from?: string }, string[], DorCommandContext>({
    docs: {
      brief: 'Drive a browser surface via your playwright CLI install.',
      fullDescription: `Forwards native playwright-cli commands to your installed @playwright/cli.
Install: npm i -g @playwright/cli
Override the executable with DORMOUSE_PLAYWRIGHT_BIN.

--key names one playwright browser in this Dormouse workspace (default: default).
The first command fixes its working directory; later commands, including relative
file paths, run there. --session (or -s) selects a native session instead.
--surface drives an existing playwright pane, including one opened from the GUI.
These three identities are mutually exclusive. --from <handle> is a placement
reference: the Surface a new playwright pane splits from, whose Workspace a
--key resolves in. It places only a pane this command creates, and cannot be
combined with --surface. dor reads these, --workspace, and --focus anywhere in
the arguments, up to an optional bare --, which it forwards unchanged;
everything else, and everything after that --, belongs to playwright. Put the --
after the command, before a value spelled like a dor flag:
  dor playwright fill e1 -- --focus

Dormouse intercepts dor-embed-size to query or set the pane's browser viewport:
  dor playwright dor-embed-size --json
  dor playwright dor-embed-size 1440 900
  dor playwright dor-embed-size --preset pane-sync

${diagnosticsHelp('dor playwright')}

open and goto accept URLs, host:port, :port, or a terminal surface handle.
Launch once with open, then navigate with goto: playwright's open restarts the
browser, dropping its tabs and cookies, while goto navigates the current tab.
Chromium sessions can be viewed and controlled in Dormouse.

${focusHelp({ minimize: false })}

${browserExitHelp('playwright')}

Examples:
  dor playwright --key app open :5173
  dor playwright --key app goto http://localhost:5173/settings
  dor playwright --key app snapshot
  dor playwright --key app click e15
  dor playwright --key docs open surface:3
  dor playwright --surface surface:4 goto :5173`,
    },
    parameters: {
      aliases: { s: 'session' },
      flags: {
        key: { kind: 'parsed', parse: stringParser, optional: true, brief: 'Workspace browser key (default "default").', placeholder: 'name' },
        session: { kind: 'parsed', parse: stringParser, optional: true, brief: 'Raw playwright session name (native spelling: -s).', placeholder: 'name' },
        surface: { kind: 'parsed', parse: stringParser, optional: true, brief: 'Existing playwright surface handle.', placeholder: 'handle' },
        from: { kind: 'parsed', parse: stringParser, brief: 'Reference Surface for placement and managed-key Workspace.', optional: true, placeholder: 'handle' },
        workspace: workspaceFlag,
        focus: focusFlag,
      },
      positional: { kind: 'array', parameter: { parse: stringParser, brief: 'Native playwright CLI arguments.', placeholder: 'args' }, minimum: 0 },
    },
    func: async () => new Error('internal: playwright passthrough was not intercepted'),
  }),
};

/** The first release whose Playwright sizes a headless Chrome window to paint
 *  its whole viewport (docs/specs/dor-browser.md -> "Playwright"). */
export const PLAYWRIGHT_MIN_VERSION = '0.1.24';

/** A warning when `playwright-cli --version` names a release below the floor;
 *  '' at or above it, or when the output names no version. */
export function playwrightVersionWarning(versionOutput: string): string {
  const found = releaseBelow(versionOutput, PLAYWRIGHT_MIN_VERSION);
  return found ? `Warning: playwright-cli ${found} is older than ${PLAYWRIGHT_MIN_VERSION}; Dormouse works around its short browser pane for now. Update it with: ${BROWSER_PROVIDERS.playwright.installHint}@latest\n` : '';
}

export const PLAYWRIGHT: BrowserCliDescriptor = {
  provider: 'playwright',
  sessionNoun: 'a playwright session name',
  sessionAliases: ['-s'],
  // `open` restarts the browser, `goto` navigates the current tab.
  navigationVerbs: new Set(['open', 'goto']),
  // Native commands that never create or resurrect a Surface
  // (docs/specs/dor-cli.md → "Browser Surface Addressing").
  noBind: new Set(['close', 'detach', 'close-all', 'kill-all', 'delete-data', 'list', 'show', 'install', 'install-browser']),
  informational: new Set(['--help', '-h', '--version', '-v']),
  // A Playwright session lives in its CLI project scope: every command runs in
  // the binding's directory, with the executable that first opened it.
  projectScoped: true,
  versionWarning: playwrightVersionWarning,
  missingBinaryMessage: (binary) => `playwright-cli is not installed (looked for '${binary}').\n\nInstall it with: ${BROWSER_PROVIDERS.playwright.installHint}\nOr set ${PLAYWRIGHT_BIN_ENV} to its full path.`,
  paths: {
    verbs: new Set(['screenshot', 'pdf', 'upload', 'drop', 'state-load', 'state-save', 'video-start', 'video-stop',
      'tracing-stop', 'response-body']),
    flags: new Set(['--filename', '--config', '--profile']),
  },
  exec: (options) => options.execPlaywright,
};

