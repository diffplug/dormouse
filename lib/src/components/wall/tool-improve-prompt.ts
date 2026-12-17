/**
 * The prompt the improve modal copies for improving a Tool. The user pastes it
 * into an agent that acts with their authority, so it states only what the
 * host recorded: a running Tool must have no channel into it. Its
 * announcements, title, page, output, and reported directory never reach it,
 * and neither does a launch they chose (`ToolLaunch`).
 */
import type { ToolOrigin } from 'dor/commands/types';
import { quotePosixArg } from 'dor/commands/shell-quote';
import { printableExact } from 'dor/commands/terminal-text';
import { readToolLaunch, type ToolLaunch } from '../../lib/platform/tool-types';
import { isToolCommandArgv } from '../../lib/session-types';
import { isToolParams, toolListIdentity } from './browser-surface';
import { toolHandlerName } from './tool-navigation';

/** What a `dor` caller started the Tool with, as the launch resolved it: the
 *  argument list of a list `run` after substitution, the command the host typed
 *  (for a string `run`, the entry's literal shell text), the canonical file or
 *  folder it was opened on, and what the caller passed. */
export type ToolLaunchFacts = ToolLaunch & { argv?: readonly string[]; command?: string; target?: string };

/** Everything the prompt may say, and nothing else. */
export type ToolImproveFacts = { surfaceId: string; launch?: ToolLaunchFacts } & (
  | { kind: 'project' | 'user'; name: string; origin?: ToolOrigin }
  | { kind: 'builtin'; name: string }
  | { kind: 'anonymous' }
);

/** How the agent should work: change the Tool in place, or first recreate the
 *  user's situation in a second copy. */
export type ToolImproveApproach = 'modify' | 'reproduce';

/** The facts a Tool Surface's identity params hold; null for any other Surface. */
export function toolImproveFacts(surfaceId: string, params: unknown): ToolImproveFacts | null {
  if (!isToolParams(params)) return null;
  const { toolName: name, toolScope: kind = 'project', toolOrigin: origin } = toolListIdentity(params);
  const launch = launchFacts(params);
  const base = { surfaceId, ...(launch ? { launch } : {}) };
  if (name === undefined) return { ...base, kind: 'anonymous' };
  // The handler name an `open` rule and `dor open --tool` take, not the kind the params hold.
  if (kind === 'builtin') return { ...base, kind, name: toolHandlerName(kind, name) ?? name };
  return { ...base, kind, name, origin };
}

/** The launch's identity params (`ToolIdentityParams`), only where a `dor`
 *  caller launched it: elsewhere a page or a Tool's output chose them. */
function launchFacts(params: Record<string, unknown>): ToolLaunchFacts | undefined {
  const launch = readToolLaunch(params.toolLaunch);
  return launch && {
    ...launch,
    ...(isToolCommandArgv(params.toolArgv) ? { argv: [...params.toolArgv] } : {}),
    ...(typeof params.command === 'string' && params.command ? { command: params.command } : {}),
    ...(typeof params.toolTarget === 'string' && params.toolTarget ? { target: params.toolTarget } : {}),
  };
}

/** A Markdown code span with every control and format character spelled out,
 *  so one fact stays one line and one span, its backticks as written. */
function code(text: string): string {
  const exact = printableExact(text);
  const fence = '`'.repeat(Math.max(0, ...(exact.match(/`+/g) ?? []).map(run => run.length)) + 1);
  const pad = /^[` ]|[` ]$/.test(exact) ? ' ' : '';
  return fence + pad + exact + pad + fence;
}

/** One line of the prompt. A `detail` line hides with the modal's details; a line with a
 *  `placeholder` ends in it while they are hidden, standing in for the detail lines it leads.
 *  Copy always takes every line, and never a placeholder. */
export interface ToolImprovePromptLine { text: string; detail?: true; placeholder?: string }

const line = (text: string, placeholder?: string): ToolImprovePromptLine => ({ text, placeholder });
const detail = (text: string): ToolImprovePromptLine => ({ text, detail: true });

function launchLines(launch: ToolLaunchFacts | undefined): ToolImprovePromptLine[] {
  if (!launch) return [];
  const started = launch.argv ? `It was started as ${launch.argv.map(code).join(' ')}, one code span per argument.`
    : launch.command ? `It was started as ${code(launch.command)}.` : null;
  return [...(started ? [detail(started)] : []), detail(`It was started in ${code(launch.cwd)}.`)];
}

/** Every prompt opens with it: the guide says how Dor Tools work, and how to see, drive, and reload this one. */
const SKILL = 'Familiarize yourself with the Dor Tool protocol by running `dor skill tools` and reading the output.';

function factLines(facts: ToolImproveFacts, approach: ToolImproveApproach): ToolImprovePromptLine[] {
  // Reproducing, the steps name it instead.
  const surface = approach === 'reproduce' ? []
    : [line(`I am using this Tool right now in ${code(facts.surfaceId)}. Look at its terminal and browser in that surface to help me.`)];
  const launch = launchLines(facts.launch);
  switch (facts.kind) {
    case 'builtin': return [
      // Reproducing, the steps name it instead.
      detail(`This is ${code(facts.name)}, a Dor Tool built into Dormouse${approach === 'reproduce' ? '' : `, running in Surface ${code(facts.surfaceId)}`}.`),
      ...launch,
      line(`It cannot be edited in place, so change my clone of its source instead, which runs as the user Tool ${code(cloneName(facts.name))}. The source is ${DOR_TOOLS_REPO}, and ${code('suite/README.md')} there explains how to build it and send files to it.`),
      line('- If my user dormouse.yml already imports a clone, change that one. `dor tool --list` prints that file\'s path and what it imports.'),
      line(`- Otherwise clone the repository as ${code('dor-tools')} in the folder holding my user dormouse.yml, and follow that README.`),
      ...(approach === 'reproduce' ? [] : [line(`Then make the change in the clone, and show me it by ${showInClone(facts.name, facts.launch?.target)}.`)]),
    ];
    case 'anonymous': return [
      detail('This is an anonymous Dor Tool running in Dormouse: no dormouse.yml declares it.'),
      ...launch,
      ...surface,
      ...(facts.launch?.argv ? [] : [line('`dor list --json` shows its command.')]),
      line('Declaring it in a dormouse.yml gives it a name and a home.'),
    ];
    default: {
      const { name, origin } = facts;
      return [
        detail(`This is a Dor Tool running in Dormouse: ${code(name)}, a ${facts.kind} Tool.`),
        ...(origin ? [detail(`It is declared in ${code(origin.file)} → ${code(`tools.${origin.entry ?? name}`)}.`)] : []),
        ...(origin?.importedBy !== undefined ? [detail(`It is imported as ${code(name)} by ${code(origin.importedBy)}.`)] : []),
        ...launch,
        ...surface,
      ];
    }
  }
}

/** The MIT repository a built-in's source lives in; its `suite/dormouse.yml` declares each as a user Tool. */
const DOR_TOOLS_REPO = 'https://github.com/diffplug/dor-tools';

/** The name `suite/dormouse.yml` gives a built-in: `file` for `builtin:file`. */
const cloneName = (name: string) => name.replace(/^builtin:/, '');

/** How the agent shows a built-in's change: the file a `dor` caller opened it on, opened in the clone. */
function showInClone(name: string, target: string | undefined): string {
  return target === undefined ? 'opening the file I was viewing in the clone'
    : `opening the same file in the clone with ${code(['dor', 'open', '--tool', cloneName(name), target].map(quotePosixArg).join(' '))}`;
}

/** The one command that starts a second copy as this one was started, or null where
 *  nothing recorded says how. A named Tool goes back through its entry, so the copy has
 *  its renderer and port strategy and picks up an edit to the entry: `--fresh` past its
 *  key, `--global` for the user file, or `dor open` where that started it. An anonymous
 *  one repeats its command, and never dedupes. */
function reproduceCommand(facts: ToolImproveFacts): string | null {
  if (!facts.launch) return null;
  const { argv, cwd, args = [], target } = facts.launch;
  const words = facts.kind === 'anonymous' ? argv && ['dor', 'tool', '--cwd', cwd, '--', ...argv]
    : facts.kind === 'builtin' ? target && ['dor', 'open', '--fresh', '--tool', facts.name, target]
      // Opened on a file, which an open records as the target alone: `dor tool` would start it on none.
      : target !== undefined && !facts.launch.args ? ['dor', 'open', '--fresh', '--cwd', cwd, '--tool', facts.name, target]
        : ['dor', 'tool', '--fresh', ...(facts.kind === 'user' ? ['--global'] : []), '--cwd', cwd, facts.name, ...(args.some(arg => arg.startsWith('-')) ? ['--'] : []), ...args];
  return words ? words.map(quotePosixArg).join(' ') : null;
}

function reproduceLines(facts: ToolImproveFacts): ToolImprovePromptLine[] {
  const running = `It is running in ${code(facts.surfaceId)}. Before changing anything,`;
  const command = reproduceCommand(facts);
  if (!command) return [line(`${running} tell me how to reproduce my problem, and leave that one as it is: nothing records how it was started, so no command starts a second copy of it.`)];
  return [
    line(`${running} reproduce my situation in a second copy of this Tool, and leave that one as it is:`, '<full details to reproduce in a new surface>'),
    detail(`1. Start the copy with ${code(command)}, which prints its Surface id.${facts.kind === 'anonymous' ? '' : ' Keep `--fresh`: without it the command reveals the running one instead.'}`),
    detail('2. Look at the copy\'s terminal and page, and confirm it shows the problem I describe below. If it does not, stop and tell me what you see.'),
    detail(facts.kind === 'builtin' ? `3. Then make the change in my clone of its source, as above, and show me the fix by ${showInClone(facts.name, facts.launch?.target)}.`
      : '3. Then change the Tool, restart or relaunch the copy as `dor skill tools` explains, and show me the fix in the copy.'),
  ];
}

export function toolImprovePromptLines(facts: ToolImproveFacts, approach: ToolImproveApproach = 'modify'): ToolImprovePromptLine[] {
  const fact = factLines(facts, approach);
  return [
    line(SKILL, '<full details included here>'), line(''), ...fact,
    // A facts paragraph of details alone hides whole, its blank line with it.
    ...(approach === 'reproduce' ? [fact.every(({ detail }) => detail) ? detail('') : line(''), ...reproduceLines(facts)] : []),
    line(''), line('What I want changed:'), line(''),
  ];
}

export function toolImprovePrompt(facts: ToolImproveFacts, approach: ToolImproveApproach = 'modify'): string {
  return toolImprovePromptLines(facts, approach).map(({ text }) => text).join('\n');
}
