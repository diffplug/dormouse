import { printableExact } from './commands/terminal-text.js';
import { readViewerArgs } from './commands/viewer-args.js';
import { errorCode, type CliFailure } from './commands/errors.js';
import {
  ArgumentParseError,
  UnexpectedFlagError,
  buildApplication,
  buildRouteMap,
  help,
  run as runStricli,
  text_en,
  type CommandContext,
  type StricliProcess,
} from '@stricli/core';
import { MissingValueError, errorLine, errorMessage, fail, renderPrintableJson, requireControlClient } from './commands/shared.js';
import { isBrowserProvider } from 'dor-lib-common/browser-providers';
import { builtinHandler, VIEW_ERROR_ARGV } from '@dor-tools/suite/file-viewer-format';
import { agentBrowserCommand } from './commands/agent-browser.js';
import { appCommand } from './commands/app.js';
import { chatCommand, withChatTargets } from './commands/chat.js';
import { arrangeCommand } from './commands/arrange.js';
import { awaitCommand } from './commands/await.js';
import { ensureCommand } from './commands/ensure.js';
import { iframeCommand, webviewCommand } from './commands/iframe.js';
import { moveCommand } from './commands/move.js';
import { killCommand } from './commands/kill.js';
import { setCommand } from './commands/set.js';
import { listCommand } from './commands/list.js';
import { readCommand } from './commands/read.js';
import { reopenCommand } from './commands/reopen.js';
import { sendCommand } from './commands/send.js';
import { skillCommand } from './commands/skill.js';
import { splitCommand } from './commands/split.js';
import { toolCommand } from './commands/tool.js';
import { openCommand } from './commands/open.js';
import { playwrightCommand } from './commands/playwright.js';
import { versionCommand } from './commands/version.js';
import { workspaceCommand } from './commands/workspace.js';
import { canonicalDorVerb } from './protocol.js';
import type {
  CliOptions,
  CliResult,
  Command,
  DorCommandContext,
  HelpPatch,
} from './commands/types.js';


const COMMANDS = [
  splitCommand,
  ensureCommand,
  toolCommand,
  openCommand,
  versionCommand,
  skillCommand,
  sendCommand,
  readCommand,
  awaitCommand,
  killCommand,
  reopenCommand,
  moveCommand,
  arrangeCommand,
  setCommand,
  iframeCommand,
  webviewCommand,
  agentBrowserCommand,
  playwrightCommand,
  listCommand,
  workspaceCommand,
  appCommand,
  chatCommand,
] as const satisfies readonly Command[];
const byName = new Map(COMMANDS.map(command => [command.name, command]));
const isHelp = (arg: string) => arg === '--help' || arg === '-h';

/** `dor <rawArgv>` on `options.host`: every command, help, and the built-in
 * Tools' private entries. The Node CLI (`cli.ts`) and the website playground
 * both run it. */
export async function runCli(rawArgv: string[], cliOptions: CliOptions): Promise<CliResult> {
  // Every Surface target a command sends may be a chat handle.
  const options = withChatTargets(cliOptions);
  // `dor o` is `dor open` from here on, so preParse, help patches, and the
  // command lookup see one name; `dor help o` resolves the same way below.
  let argv = rawArgv.slice();
  if (argv.length === 1 && (argv[0] === '--version' || argv[0] === '-v')) argv[0] = 'version';
  else if (argv.length) argv[0] = canonicalDorVerb(argv[0]);
  try { argv = readViewerArgs(argv); }
  catch { return fail('Invalid encoded viewer arguments'); }
  // `dor agent-browser <args...>` and `dor playwright <args...>` forward args verbatim to the
  // provider's CLI, so they must never reach stricli's flag parser. Only a bare
  // `--help`/`-h` falls through to stricli; `dor help agent-browser` starts with
  // `help`, so it never matches here and is rewritten below.
  if (isBrowserProvider(argv[0]) && !(argv.length === 2 && isHelp(argv[1]))) {
    return options.host.runBrowserCli(argv[0], argv.slice(1), options);
  }
  // `dor __tool-key <launch>`: how a Tool's launch line redeems its launch for
  // the run's key (docs/specs/dor-cli.md -> Tool runs).
  if (argv[0] === '__tool-key' && argv.length === 2) {
    const client = requireControlClient(options);
    try {
      if (client instanceof Error) throw client;
      return { stdout: (await client.redeemToolLaunch(argv[1])).key, stderr: '', exitCode: 0 };
    } catch (error) {
      // Exit 0, so no shell's line stops before its command: pwsh's native-command error preference would.
      return { ...fail(errorMessage(error)), exitCode: 0 };
    }
  }
  // `dor __view-<kind> <path>`, the `BUILTIN_HANDLERS` verbs, are the
  // built-in Tools' private entries (docs/specs/dor-tools-suite.md). Their
  // servers outlive this call, writing their title and OSC 367 announcement
  // to the terminal under the run's key; `builtin:folder`'s page selects and
  // activates files with OSC 367 `open`. They print nothing.
  const builtin = builtinHandler('argv', argv[0]);
  if (builtin && argv.length === 2) {
    const { runFileViewer, runFolderViewer } = await options.host.loadBuiltinViewers();
    await (builtin.opens === 'folder' ? runFolderViewer(argv[1]) : runFileViewer(argv[1], builtin.format));
    return { stdout: '', stderr: '', exitCode: 0 };
  }
  // `dor __view-error <target> <message>` is the page a failed OSC 367 `open`
  // shows in the preview slot.
  if (argv[0] === VIEW_ERROR_ARGV && argv.length === 3) {
    const { runErrorViewer } = await options.host.loadBuiltinViewers();
    await runErrorViewer(argv[1], argv[2]);
    return { stdout: '', stderr: '', exitCode: 0 };
  }

  if (argv[0] === 'help') {
    const subject = argv[1] && canonicalDorVerb(argv[1]);
    argv = subject && byName.has(subject) ? [subject, '--help'] : ['--help'];
  }
  const [commandName, ...raw] = argv;
  const command = byName.get(commandName);

  // Consume values before looking for help, JSON or the forwarding delimiter.
  // Only stricli sees tokens, since its scanner rejects empty or multiline values.
  const valued = new Set(Object.entries(command?.command.parameters.flags ?? {})
    .filter(([, flag]) => flag.kind === 'parsed')
    .flatMap(([name]) => [`--${name}`, `--${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`]));
  const args: string[] = [];
  const scannerArgs: string[] = [];
  const flagValues = new Map<string, string>();
  for (let index = 0; index < raw.length; index++) {
    const arg = raw[index];
    if (arg === '--') {
      const tail = raw.slice(index);
      args.push(...tail);
      scannerArgs.push(...tail);
      break;
    }
    const equals = arg.indexOf('=');
    const name = equals < 0 ? arg : arg.slice(0, equals);
    if (valued.has(name) && (equals >= 0 || index + 1 < raw.length)) {
      const value = equals >= 0 ? arg.slice(equals + 1) : raw[++index];
      const token = `dor-value-${flagValues.size}`;
      flagValues.set(token, value);
      args.push(`${name}=${value}`);
      scannerArgs.push(`${name}=${token}`);
    } else {
      args.push(arg);
      scannerArgs.push(arg);
    }
  }
  const boundary = args.indexOf('--');
  const flags = boundary < 0 ? args : args.slice(0, boundary);
  const showHelp = !commandName || (isHelp(commandName) && !args.length) || (command && flags.some(isHelp));
  const json = !showHelp && flags.some(arg => arg === '--json' || /^--json=true$/i.test(arg));
  let failure: CliFailure | undefined;
  const reportFailure = (value: CliFailure) => { failure = value; };
  const finish = (result: CliResult): CliResult => !json || result.exitCode === 0 ? result : {
    ...result,
    stdout: renderPrintableJson({ error: failure ?? { code: 'COMMAND_FAILED', message: 'command failed' } }),
  };

  if (command?.preParse && !showHelp) {
    const check = command.preParse(args);
    if (!check.ok) {
      reportFailure({ code: 'INVALID_ARGUMENT', message: check.message });
      return finish(fail(printableExact(check.message)));
    }
  }

  const value = (input: string) => flagValues.get(input) ?? input;
  const record = (code: CliFailure['code'], message: string) => {
    reportFailure({ code, message });
    return errorLine(printableExact(message));
  };
  const failed = (error: unknown) => record('COMMAND_FAILED', errorMessage(error));
  const app = buildApplication(
    buildRouteMap({
      routes: Object.fromEntries(COMMANDS.map(({ name, command }) => [name, {
        ...command,
        parameters: {
          ...command.parameters,
          flags: Object.fromEntries(Object.entries(command.parameters.flags ?? {}).map(([name, flag]) => [name,
            flag.kind !== 'parsed' ? flag : {
              ...flag,
              parse(this: CommandContext, input: string) {
                return flag.parse.call(this, value(input));
              },
            },
          ])),
        },
      }])),
      docs: {
        brief: 'control Dormouse from a terminal',
        fullDescription: `Dormouse bundles the dor CLI into every terminal it launches.

First-party --json prints one result object on stdout. Failures print {"error":{"code":"...","message":"..."}} and retain a nonzero exit status; stderr carries diagnostics. Error codes are INVALID_ARGUMENT (parsing), CONTROL_UNAVAILABLE (no host endpoint, or no host answered before the request was sent), COMMAND_FAILED (validation or execution), TIMEOUT, SURFACE_DIED, CANCELLED (a picker was dismissed), NO_CHAT (dor chat's target shows no chat), and OWNER_UNAVAILABLE (a T3 chat while T3 Code is not running). Exit 1 means failure; await uses 2 for timeout and 3 for Surface death. Help stays text. Browser-provider output and exit status belong to the provider, except exit 4: the provider command succeeded but its browser Surface could not be opened, so do not repeat it blindly.`,
      },
    }),
    {
      name: 'dor',
      scanner: {
        allowArgumentEscapeSequence: true,
        caseStyle: 'allow-kebab-for-camel',
      },
      documentation: {
        disableAnsiColor: true,
      },
      localization: {
        text: {
          ...text_en,
          commandErrorResult: error => record(errorCode(error), error.message),
          exceptionWhileLoadingCommandContext: failed,
          exceptionWhileLoadingCommandFunction: failed,
          exceptionWhileRunningCommand: failed,
          noCommandRegisteredForInput: ({ input }) => record('INVALID_ARGUMENT', `unknown command '${input}'`),
          exceptionWhileParsingArguments(error) {
            if (error instanceof ArgumentParseError && error.exception instanceof MissingValueError) {
              return record('INVALID_ARGUMENT', `--${error.externalFlagNameOrPlaceholder} requires a value`);
            } else if (error instanceof ArgumentParseError) {
              return record('INVALID_ARGUMENT', `Failed to parse "${value(error.input)}" for ${error.externalFlagNameOrPlaceholder}: ${errorMessage(error.exception)}`);
            } else if (error instanceof UnexpectedFlagError) {
              return record('INVALID_ARGUMENT', `Too many arguments for --${error.externalFlagName}, encountered "${value(error.input)}" after "${value(error.previousInput)}"`);
            }
            return record('INVALID_ARGUMENT', errorMessage(error));
          },
        },
      },
    },
    // Replaces stricli's default integration set, which also registers
    // `--help-all`/`-H`. That flag bypasses the `helpPatches` below
    // (which only fire for `--help`/`-h`), so it printed raw generated usage lines
    // that contradict what the commands accept — `dor ensure ... <command>...`
    // without the `--` that `validateEnsureDelimiter` requires, and the
    // mutually-exclusive `split`/`send` flags shown as freely combinable. Dropping
    // it leaves `--help` as the single documented help surface.
    {
      help: help({
        brief: text_en.briefs.help,
        alias: 'h',
        defaultForRouteMap: true,
        includeHidden: false,
        // stricli would derive these from `documentation`, but an explicit
        // integration set opts out of that defaulting, so restate them.
        formatting: {
          useAliasInUsageLine: false,
          onlyRequiredInUsageLine: false,
          caseStyle: 'convert-camel-to-kebab',
        },
      }),
    },
  );

  let stdout = '';
  let stderr = '';
  const env: Record<string, string> = {};
  for (const [key, entry] of Object.entries(options.env ?? {})) {
    if (typeof entry === 'string') env[key] = entry;
  }
  const process: StricliProcess = {
    stdout: { write(chunk) { stdout += chunk; } },
    stderr: { write(chunk) { stderr += chunk; } },
    env,
  };
  await runStricli(app, commandName ? [commandName, ...scannerArgs] : [], {
    process,
    forCommand: (): DorCommandContext => ({ process, options, commandArgs: args, reportFailure }),
  });

  if (showHelp && command) {
    const end = stdout.indexOf('\n\n');
    const split = end < 0 ? stdout.length : end;
    stdout = patchHelp(stdout.slice(0, split), command, 'command-usage')
      + patchHelp(stdout.slice(split), command, 'command-detail');
  } else if (showHelp) {
    for (const entry of COMMANDS) stdout = patchHelp(stdout, entry, 'root');
  }

  // Commands that need a verdict richer than pass/fail set `process.exitCode`
  // themselves and return void — stricli assigns its own with `??=`, so theirs
  // survives (`dor await`: 2 for a timeout, 3 for a dead surface). Pass such a
  // code through, and collapse everything else to 1: stricli's own codes are all
  // negative and all mean "usage or target error", as does any other shape that
  // could not be a deliberate verdict (NaN, fractional, shell-reserved).
  const code = Number(process.exitCode ?? 0);
  const exitCode = Number.isInteger(code) && code >= 0 && code < 126 ? code : 1;
  return finish({ exitCode, stdout, stderr });
}

function patchHelp(text: string, command: Command, scope: HelpPatch['scope']): string {
  for (const { scope: target, findReplace = [], remove = [] } of command.helpPatches ?? []) {
    if (target !== scope) continue;
    if (findReplace.length % 2) throw new Error('help patch findReplace must contain find/replace pairs');
    for (let i = 0; i < findReplace.length; i += 2) {
      text = text.replace(compileHelpPattern(findReplace[i]), () => findReplace[i + 1]);
    }
    for (const find of remove) text = text.replace(compileHelpPattern(find), '');
  }
  return text;
}

const HELP_PATTERN_TOKENS: Readonly<Record<string, string>> = {
  LS: '^[ \\t]*',
  'TO-EOL': '[^\\n]*(?:\\n|$)',
  WS: '[ \\t]+',
};

/** A literal find pattern with `<TOKEN>`s. Odd parts of the split are token
 *  names; a `<` left in a literal part has no `>` after it. */
function compileHelpPattern(pattern: string): RegExp {
  if (!pattern) throw new Error('help patch must not use an empty find pattern');
  return new RegExp(pattern.split(/<([^>]*)>/).map((part, index) => {
    if (index % 2) {
      const token = HELP_PATTERN_TOKENS[part];
      if (!token) throw new Error(`unknown help patch token <${part}>`);
      return token;
    }
    if (part.includes('<')) throw new Error(`help patch pattern has an unterminated token: ${pattern}`);
    return part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  }).join(''), 'gm');
}
