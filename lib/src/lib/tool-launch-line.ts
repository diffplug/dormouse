import { quotePosixArg, withoutPowerShellLegacy, withPowerShellLegacy, type ShellCommandKind } from 'dor/commands/shell-quote';
/** A word PowerShell reads literally: bare, single-quoted (any of its single
 *  quotes doubled inside), or double-quoted with nothing it expands
 *  (`quoteWindowsPortableArg`'s form). */
const POWERSHELL_WORD = String.raw`(?:[^\s'"\u2018-\u201e\x60$@;|&<>(){},#]+|'(?:[^'\u2018-\u201b]|['\u2018-\u201b]{2})*'|"(?:[^"\u201c-\u201e\x60$]|\$(?=\\))*")`;
/** A PowerShell command whose words `dor` can take as its arguments, after `&`
 *  when the program is quoted. */
const POWERSHELL_WORDS = new RegExp(`^(?:& (?='))?${POWERSHELL_WORD}(?: ${POWERSHELL_WORD})*$`);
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
    const legacy = withoutPowerShellLegacy(command);
    const words = legacy ?? command;
    if (!POWERSHELL_WORDS.test(words)) return null;
    line = `dor __run-tool ${launch} -- ${words.replace(/^& /, '')}`;
    if (legacy !== null) line = withPowerShellLegacy(line);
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
  const legacy = withoutPowerShellLegacy(line);
  const powershell = POWERSHELL_LINE.exec(legacy ?? line);
  if (!powershell) return null;
  const words = powershell[2].startsWith("'") ? `& ${powershell[2]}` : powershell[2];
  return { launch: powershell[1], command: legacy !== null ? withPowerShellLegacy(words) : words };
}

/** A reported command line as the user knows it: without a launch line's
 *  wrapper, so headers, matching, and persistence see the bare command. */
export function withoutToolLaunch(commandLine: string): string {
  return parseToolLaunchLine(commandLine)?.command ?? commandLine;
}
