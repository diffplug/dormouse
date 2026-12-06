import { quotePosixArg, type ShellCommandKind } from 'dor/commands/shell-quote';

/** The block `buildShellCommandForKind` wraps a PowerShell command in when an
 *  argument needs the legacy native binder. */
const LEGACY_OPEN = "& { $PSNativeCommandArgumentPassing = 'Legacy'; ";
const LEGACY_CLOSE = ' }';
/** A PowerShell command whose words `dor` can take as its arguments: bare
 *  words and single-quoted strings, after `&` when the program is quoted. */
const POWERSHELL_WORDS = /^(?:& (?='))?(?:[^\s'"`$@;|&<>(){},#]+|'(?:[^']|'')*')(?: (?:[^\s'"`$@;|&<>(){},#]+|'(?:[^']|'')*'))*$/;
const POSIX_LINE = /^dor __run-tool ([0-9a-f]{32}) -- sh -c ((?:[^'\\\s]|'[^']*'|\\.)+)$/s;
const POWERSHELL_LINE = /^dor __run-tool ([0-9a-f]{32}) -- (.+)$/s;

/**
 * The line the host types to run a Tool under its run's key
 * (`docs/specs/dor-tool.md` -> OSC 367): `dor __run-tool` redeems the one-time
 * `launch` id and runs the command with `DOR_TOOL_KEY` in that process's
 * environment alone, so the shell never sees the key. A posix shell hands it
 * the command for `sh -c`; PowerShell, the command's own words. Null for a
 * PowerShell command it cannot take whole, which then runs bare and unkeyed.
 *
 * Typed only into a shell that reports integration, which cmd never does: a
 * Session classified as cmd is a Windows one with no shell named, running
 * PowerShell.
 */
export function toolLaunchLine(kind: ShellCommandKind, launch: string, command: string): string | null {
  let line: string;
  if (kind === 'posix') line = `dor __run-tool ${launch} -- sh -c ${quotePosixArg(command)}`;
  else {
    const legacy = command.startsWith(LEGACY_OPEN) && command.endsWith(LEGACY_CLOSE);
    const words = legacy ? command.slice(LEGACY_OPEN.length, -LEGACY_CLOSE.length) : command;
    if (!POWERSHELL_WORDS.test(words)) return null;
    line = `dor __run-tool ${launch} -- ${words.replace(/^& /, '')}`;
    if (legacy) line = `${LEGACY_OPEN}${line}${LEGACY_CLOSE}`;
  }
  // Headers, matching, and persistence read the command back from the line.
  return parseToolLaunchLine(line)?.command === command ? line : null;
}

/** A launch line's id and bare command; null for any other line. */
export function parseToolLaunchLine(line: string): { launch: string; command: string } | null {
  const posix = POSIX_LINE.exec(line);
  if (posix) {
    // The one word `quotePosixArg` wrote: quoted runs and escaped characters.
    const command = posix[2].replace(/'([^']*)'|\\(.)/gs, (_, quoted?: string, escaped?: string) => quoted ?? escaped!);
    return quotePosixArg(command) === posix[2] ? { launch: posix[1], command } : null;
  }
  const legacy = line.startsWith(LEGACY_OPEN) && line.endsWith(LEGACY_CLOSE);
  const powershell = POWERSHELL_LINE.exec(legacy ? line.slice(LEGACY_OPEN.length, -LEGACY_CLOSE.length) : line);
  if (!powershell) return null;
  const words = powershell[2].startsWith("'") ? `& ${powershell[2]}` : powershell[2];
  return { launch: powershell[1], command: legacy ? `${LEGACY_OPEN}${words}${LEGACY_CLOSE}` : words };
}

/** A reported command line as the user knows it: without a launch line's
 *  wrapper, so headers, matching, and persistence see the bare command. */
export function withoutToolLaunch(commandLine: string): string {
  return parseToolLaunchLine(commandLine)?.command ?? commandLine;
}
