import type { ShellCommandKind } from 'dor/commands/shell-quote';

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
 * The syntax of a Session's keyed launch line, or null where it gets none: a
 * shell without live integration, which nothing could retire a key in, except
 * cmd, which never has any (`docs/specs/dor-tool.md` -> OSC 367). An
 * integrated Session classified as cmd names no shell and runs another, which
 * only PowerShell's integration reports from.
 */
export function keyedShell(kind: ShellCommandKind, shell: string | undefined, integrated: boolean): KeyedShell | null {
  if (!integrated) return kind === 'cmd' ? 'cmd' : null;
  if (kind !== 'posix') return 'powershell';
  return (shell ?? '').replace(/\\/g, '/').split('/').pop() === 'fish' ? 'fish' : 'posix';
}

/** What the host types to run `command` under the key `launch` redeems. */
export function toolLaunchLine(shell: KeyedShell, launch: string, command: string): string {
  const [before, after, end] = KEY_LINES[shell];
  return `${before}${launch}${after}${command}${end}`;
}

/** A launch line's id and bare command, the text before it kept; `command`
 *  is null where only the key's statement is there (bash's `BASH_COMMAND`).
 *  Null for text with no launch line. */
export function parseToolLaunchLine(text: string): { launch: string; command: string | null } | null {
  for (const [before, after, end] of Object.values(KEY_LINES)) {
    const at = text.indexOf(before);
    const launch = text.slice(at + before.length, at + before.length + 32);
    if (at < 0 || !/^[0-9a-f]{32}$/.test(launch)) continue;
    const rest = text.slice(at + before.length + launch.length);
    if (!rest.startsWith(after)) return { launch, command: null };
    const command = rest.slice(after.length);
    return { launch, command: text.slice(0, at) + (end && command.endsWith(end) ? command.slice(0, -end.length) : command) };
  }
  return null;
}

/** A reported command line or title as the user knows it: without a launch
 *  line's key statement, so headers, matching, and persistence see the bare
 *  command. `typed`, the Session's last launch, names the command a report of
 *  the key's statement alone stands for. */
export function withoutToolLaunch(text: string, typed?: { launch: string; command: string }): string {
  const parsed = parseToolLaunchLine(text);
  if (parsed?.command != null) return parsed.command;
  return parsed && typed?.launch === parsed.launch ? typed.command : text;
}
