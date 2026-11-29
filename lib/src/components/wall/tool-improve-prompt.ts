/**
 * The prompt a Tool's Terminal Context copies for improving it. The user
 * pastes it into an agent that acts with their authority, so it states only
 * what the host resolved at launch: a running Tool must have no channel into
 * it. Its announcements, title, page, output, and reported directory never
 * reach it. The launch arguments may, but only where a caller asks for them
 * (`launch`): the copied prompt still omits them, the improve panel prototype
 * shows them.
 */
import type { ToolOrigin } from 'dor/commands/types';
import { quotePosixArg } from 'dor/commands/shell-quote';
import { printableExact } from 'dor/commands/terminal-text';
import { isToolCommandArgv } from '../../lib/session-types';
import { isToolParams, toolListIdentity } from './browser-surface';
import { toolHandlerName } from './tool-navigation';

/** What the Tool was started with, as the launch resolved it: the argument list of
 *  a list `run` after substitution, the command the host typed (for a string `run`,
 *  the entry's literal shell text), the canonical file or folder it was opened on,
 *  the directory it was launched from, and the arguments its caller passed. */
export type ToolLaunchFacts = { argv?: readonly string[]; command?: string; target?: string; cwd?: string; inputs?: readonly string[] };

/** Everything the prompt may say, and nothing else. */
export type ToolImproveFacts = { surfaceId: string; launch?: ToolLaunchFacts } & (
  | { kind: 'project' | 'user'; name: string; origin?: ToolOrigin }
  | { kind: 'builtin'; name: string }
  | { kind: 'anonymous' }
);

/** How the agent should work: change the Tool in place, or first recreate the
 *  user's situation in a second copy. */
export type ToolImproveApproach = 'modify' | 'reproduce';

/** The facts a Tool Surface's identity params hold; null for any other Surface.
 *  `launch` adds the launch arguments and target. */
export function toolImproveFacts(surfaceId: string, params: unknown, { launch = false }: { launch?: boolean } = {}): ToolImproveFacts | null {
  if (!isToolParams(params)) return null;
  const { toolName: name, toolScope: kind = 'project', toolOrigin: origin } = toolListIdentity(params);
  const launched = launch ? launchFacts(params) : undefined;
  const base = { surfaceId, ...(launched ? { launch: launched } : {}) };
  if (name === undefined) return { ...base, kind: 'anonymous' };
  // The handler name an `open` rule and `dor open --tool` take, not the kind the params hold.
  if (kind === 'builtin') return { ...base, kind, name: toolHandlerName(kind, name) ?? name };
  return { ...base, kind, name, origin };
}

/** Only the launch's identity params (`ToolIdentityParams`), which the Wall writes from
 *  the host's lookup or the caller's argv; never a field the running Tool can change. */
function launchFacts(params: Record<string, unknown>): ToolLaunchFacts | undefined {
  const facts: ToolLaunchFacts = {
    ...(isToolCommandArgv(params.toolArgv) ? { argv: [...params.toolArgv] } : {}),
    ...(typeof params.command === 'string' && params.command ? { command: params.command } : {}),
    ...(typeof params.toolTarget === 'string' && params.toolTarget ? { target: params.toolTarget } : {}),
    // Prototype: no launch records these two yet; the stories' fixtures carry them.
    ...(typeof params.toolCwd === 'string' && params.toolCwd ? { cwd: params.toolCwd } : {}),
    ...(isToolCommandArgv(params.toolInputs) ? { inputs: [...params.toolInputs] } : {}),
  };
  return Object.keys(facts).length ? facts : undefined;
}

/** A Markdown code span with every control and format character spelled out,
 *  so one fact stays one line and one span, its backticks as written. */
function code(text: string): string {
  const exact = printableExact(text);
  const fence = '`'.repeat(Math.max(0, ...(exact.match(/`+/g) ?? []).map(run => run.length)) + 1);
  const pad = /^[` ]|[` ]$/.test(exact) ? ' ' : '';
  return fence + pad + exact + pad + fence;
}

function launchLines(launch: ToolLaunchFacts | undefined): string[] {
  if (!launch) return [];
  const started = launch.argv ? `It was started as ${launch.argv.map(code).join(' ')}, one code span per argument.`
    : launch.command ? `It was started as ${code(launch.command)}.` : null;
  return [...(started ? [started] : []), ...(launch.cwd ? [`It was started in ${code(launch.cwd)}.`] : [])];
}

/** Every prompt opens with it: the guide says how Dor Tools work, and how to see, drive, and reload this one. */
const SKILL = 'Familiarize yourself with the Dor Tool protocol by running `dor skill tools` and reading the output.';

function factLines(facts: ToolImproveFacts, approach: ToolImproveApproach): string[] {
  const surface = approach === 'reproduce'
    ? `It is running in Surface ${code(facts.surfaceId)}, where I hit the problem: read its terminal and look at its page, but do not restart, reload, or drive it.`
    : `It is running in Surface ${code(facts.surfaceId)}: read its terminal and look at its page there to judge your work.`;
  const launch = launchLines(facts.launch);
  switch (facts.kind) {
    case 'builtin': return [
      `This is ${code(facts.name)}, a Dor Tool built into Dormouse, running in Surface ${code(facts.surfaceId)}.`,
      ...launch,
      'It cannot be edited in place. The two ways to change it:',
      '- Write a user Tool of my own and select it with an `open` rule in my user dormouse.yml. `dor tool --list` prints that file\'s path, and `dor open --help` explains open rules.',
      '- Or file an issue at https://github.com/diffplug/dormouse/issues.',
    ];
    case 'anonymous': return [
      'This is an anonymous Dor Tool running in Dormouse: no dormouse.yml declares it.',
      ...launch,
      surface,
      ...(facts.launch?.argv ? [] : ['`dor list --json` shows its command.']),
      'Declaring it in a dormouse.yml gives it a name and a home.',
    ];
    default: {
      const { name, origin } = facts;
      return [
        `This is a Dor Tool running in Dormouse: ${code(name)}, a ${facts.kind} Tool.`,
        ...(origin ? [`It is declared in ${code(origin.file)} → ${code(`tools.${origin.entry ?? name}`)}.`] : []),
        ...(origin?.importedBy !== undefined ? [`It is imported as ${code(name)} by ${code(origin.importedBy)}.`] : []),
        ...launch,
        surface,
      ];
    }
  }
}

/** The one command that starts a second copy as this one was started, or null where
 *  nothing recorded says how. A named Tool goes back through its entry, so the copy has
 *  its renderer and port strategy and picks up an edit to the entry: `--fresh` past its
 *  key, `--global` for the user file. An anonymous one repeats its command, and never dedupes. */
function reproduceCommand(facts: ToolImproveFacts): string | null {
  const { argv, cwd, inputs = [], target } = facts.launch ?? {};
  const at = cwd ? ['--cwd', cwd] : [];
  const words = facts.kind === 'builtin' ? target && ['dor', 'open', '--fresh', '--tool', facts.name, target]
    : facts.kind === 'anonymous' ? argv && ['dor', 'tool', ...at, '--', ...argv]
      : ['dor', 'tool', '--fresh', ...(facts.kind === 'user' ? ['--global'] : []), ...at, facts.name, ...(inputs.some(input => input.startsWith('-')) ? ['--'] : []), ...inputs];
  return words ? words.map(quotePosixArg).join(' ') : null;
}

function reproduceLines(facts: ToolImproveFacts): string[] {
  const keep = `leave the one in Surface ${code(facts.surfaceId)} as it is`;
  const command = reproduceCommand(facts);
  if (!command) return [`Before changing anything, tell me how to reproduce my problem, and ${keep}: nothing records how it was started, so no command starts a second copy of it.`];
  const builtin = facts.kind === 'builtin';
  return [
    `Before changing anything, reproduce my situation in a second copy of this Tool, and ${keep}:`,
    `1. Start the copy with ${code(command)}, which prints its Surface id.${facts.kind === 'anonymous' ? '' : ' Keep `--fresh`: without it the command reveals the running one instead.'}`,
    '2. Look at the copy\'s terminal and page, and confirm it shows the problem I describe below. If it does not, stop and tell me what you see.',
    builtin ? '3. Then write the change as a user Tool of my own, and show me the fix by opening the same file in it. If the fix belongs in Dormouse instead, put these steps in the issue.'
      : '3. Then change the Tool, restart or relaunch the copy as `dor skill tools` explains, and show me the fix in the copy.',
  ];
}

export function toolImprovePrompt(facts: ToolImproveFacts, approach: ToolImproveApproach = 'modify'): string {
  return [SKILL, '', ...factLines(facts, approach), ...(approach === 'reproduce' ? ['', ...reproduceLines(facts)] : []), '', 'What I want changed:', ''].join('\n');
}
