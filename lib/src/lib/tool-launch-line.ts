import { shellCommandKind } from 'dor/commands/shell-quote';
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
 * The syntax of a keyed launch line in `shell`, the shell the Session's PTY
 * started, as its owner reports it with each mint (`MintedLaunch.shell`),
 * whatever integration reports. Null where it reports none.
 */
export function keyedShell(shell: string | undefined): KeyedShell | null {
  if (!shell) return null;
  const kind = shellCommandKind(shell, '');
  if (kind !== 'posix') return kind;
  return commandProgramName(shell).toLowerCase() === 'fish' ? 'fish' : 'posix';
}

/** What the host types to run `command` under the key `launch` redeems. */
export function toolLaunchLine(shell: KeyedShell, launch: string, command: string): string {
  const [before, after, end] = KEY_LINES[shell];
  return `${before}${launch}${after}${command}${end}`;
}

/** A launch line's id, the text before its key's statement, and its bare
 *  command, read literally: what follows the statement, nothing where the
 *  text ends inside it. The text before is kept on `command`. Null for text
 *  with no launch line. */
export function parseToolLaunchLine(text: string): { launch: string; head: string; command: string } | null {
  // Every title and command line passes here; nearly none is a launch line.
  if (!text.includes('dor __tool-key ')) return null;
  for (const [before, after, end] of Object.values(KEY_LINES)) {
    const at = text.indexOf(before);
    if (at < 0) continue;
    const launch = text.slice(at + before.length, at + before.length + 32);
    if (!/^[0-9a-f]{32}$/.test(launch)) continue;
    const rest = text.slice(at + before.length + launch.length);
    const tail = rest.startsWith(after) ? rest.slice(after.length) : '';
    const head = text.slice(0, at);
    return { launch, head, command: head + (end && tail.endsWith(end) ? tail.slice(0, -end.length) : tail) };
  }
  return null;
}

/** Each line's text up to and including the variable's name. */
const SETUP_HEADS = Object.values(KEY_LINES).map(([before]) => before.slice(0, before.indexOf('DOR_TOOL_KEY') + 'DOR_TOOL_KEY'.length));

/** Whether a title shows a key's statement shortened past its launch id, as
 *  fish's default title does. */
export function isToolLaunchSetup(title: string): boolean {
  return SETUP_HEADS.some((head) => title.includes(head));
}

/** `text` without whitespace or controls, as an echo is compared. */
export const squeezed = (text: string): string => text.replace(/[\s\p{Cc}]+/gu, '');

/** Whether `seen`, squeezed, can still be the start of the echo of `command`
 *  typed bare or as a launch line, in any shell under any id. */
export function mayEchoLaunch(seen: string, command: string): boolean {
  const bare = squeezed(command);
  return bare.startsWith(seen) || Object.values(KEY_LINES).some(([before, after, end]) => {
    const head = squeezed(before);
    if (seen.length <= head.length) return head.startsWith(seen);
    const rest = seen.slice(head.length);
    return seen.startsWith(head) && /^[0-9a-f]{0,32}$/.test(rest.slice(0, 32))
      && (rest.length <= 32 || squeezed(after + command + end).startsWith(rest.slice(32)));
  });
}

/** A reported command line or title as the user knows it: without a launch
 *  line's key statement, so headers, matching, and persistence see the bare
 *  command. */
export function withoutToolLaunch(text: string): string {
  return parseToolLaunchLine(text)?.command ?? text;
}
