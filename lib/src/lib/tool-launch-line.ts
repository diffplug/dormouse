import type { ShellCommandKind } from 'dor/commands/shell-quote';
import { commandProgramName } from './terminal-state';

/**
 * A keyed launch line in each shell's syntax, around its one-time launch id:
 * before the id, after it up to the command, and after the command. The line
 * sets `DOR_TOOL_KEY` from `dor __tool-key <id>` in the pane's own shell, then
 * runs the command as typed, so its aliases, functions, pipelines, and state
 * work as at the prompt. An unknown or spent id leaves the variable empty.
 *
 * cmd clears the variable first and after, and sets it with `for /f` inside a
 * block of its own: a `do` body runs to the end of the line, `&`s included,
 * and the command must stay outside any block, where a `)` cannot end one.
 * `%k` is the prompt's spelling of the loop variable.
 */
const KEY_LINES = {
  posix: ['export DOR_TOOL_KEY="$(dor __tool-key ', ')"; ', ''],
  fish: ['set -gx DOR_TOOL_KEY (dor __tool-key ', '); ', ''],
  powershell: ['$env:DOR_TOOL_KEY = (dor __tool-key ', '); ', ''],
  cmd: [`set "DOR_TOOL_KEY=" & (for /f "delims=" %k in ('dor __tool-key `, `') do @set "DOR_TOOL_KEY=%k") & `, ' & set "DOR_TOOL_KEY="'],
} as const;

export type KeyedShell = keyof typeof KEY_LINES;

/**
 * The syntax of a Session's keyed launch line, from the family of the shell
 * the host started (`shellCommandKind`; a Windows Session naming none runs the
 * host's cmd), whatever integration reports. Null where the family is unknown:
 * elsewhere a Session naming no shell runs the host's login shell, which the
 * window cannot see, so its launch is typed bare.
 */
export function keyedShell(kind: ShellCommandKind, shell: string | undefined): KeyedShell | null {
  if (kind !== 'posix') return kind;
  if (!shell) return null;
  return commandProgramName(shell).toLowerCase() === 'fish' ? 'fish' : 'posix';
}

/** What the host types to run `command` under the key `launch` redeems. */
export function toolLaunchLine(shell: KeyedShell, launch: string, command: string): string {
  const [before, after, end] = KEY_LINES[shell];
  return `${before}${launch}${after}${command}${end}`;
}

/** The bare command of each launch this window typed, the latest few, so a
 *  report naming a launch but not its whole command (bash with history off
 *  reports the key's statement alone; a report cut short) reads as it. */
const typedLaunches = new Map<string, string>();

/** Records that the window typed `launch` to run `command`. */
export function rememberToolLaunch(launch: string, command: string): void {
  typedLaunches.set(launch, command);
  if (typedLaunches.size > 16) typedLaunches.delete(typedLaunches.keys().next().value!);
}

/** A launch line's id and bare command, the text before it kept; null for
 *  text with no launch line. The command is what follows the key's
 *  statement, nothing where the text ends inside it, or the whole command
 *  the window typed for that launch where the text holds no more than it
 *  (a report cut short, or bash's key statement alone). */
export function parseToolLaunchLine(text: string): { launch: string; command: string } | null {
  // Every title and command line passes here; nearly none is a launch line.
  if (!text.includes('dor __tool-key ')) return null;
  for (const [before, after, end] of Object.values(KEY_LINES)) {
    const at = text.indexOf(before);
    if (at < 0) continue;
    const launch = text.slice(at + before.length, at + before.length + 32);
    if (!/^[0-9a-f]{32}$/.test(launch)) continue;
    const rest = text.slice(at + before.length + launch.length);
    const tail = rest.startsWith(after) ? rest.slice(after.length) : '';
    const read = end && tail.endsWith(end) ? tail.slice(0, -end.length) : tail;
    const typed = typedLaunches.get(launch);
    return { launch, command: text.slice(0, at) + (typed !== undefined && read.length <= typed.length ? typed : read) };
  }
  return null;
}

/** A reported command line or title as the user knows it: without a launch
 *  line's key statement, so headers, matching, and persistence see the bare
 *  command. */
export function withoutToolLaunch(text: string): string {
  return parseToolLaunchLine(text)?.command ?? text;
}
