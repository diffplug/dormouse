import { quotePosixArg, withoutPowerShellLegacy, withPowerShellLegacy, type ShellCommandKind } from 'dor/commands/shell-quote';
/** A word PowerShell reads literally: bare, single-quoted (any of its single
 *  quotes doubled inside), or double-quoted with nothing it expands
 *  (`quoteWindowsPortableArg`'s form). */
const POWERSHELL_WORD = String.raw`(?:[^\s'"‘-„\x60$@;|&<>(){},#]+|'(?:[^'‘-‛]|['‘-‛]{2})*'|"(?:[^"“-„\x60$]|\$(?=\\))*")`;
/** A PowerShell command whose words `dor` can take as its arguments, after `&`
 *  when the program is quoted. */
const POWERSHELL_WORDS = new RegExp(`^(?:& (?='))?${POWERSHELL_WORD}(?: ${POWERSHELL_WORD})*$`);
/** The shells a posix launch line runs its command under, by name. */
const POSIX_TOOL_SHELLS = ['bash', 'zsh', 'fish'];
/** A launch line's wrapper, wherever it starts: its id, and a posix line's shell. */
const LAUNCH_WRAPPER = /dor __run-tool ([0-9a-f]{32}) -- (?:(sh|bash|zsh|fish) -c )?/;

/** The shell a posix pane's Tool command runs under: the pane's own where it
 *  is bash, zsh, or fish; bash in a WSL pane, the one Dormouse integrates
 *  there; else `sh`. */
export function toolShell(shell: string | undefined): string {
  const stem = (shell ?? '').replace(/\\/g, '/').split('/').pop()!.toLowerCase().replace(/\.exe$/, '');
  if (stem === 'wsl') return 'bash';
  return POSIX_TOOL_SHELLS.includes(stem) ? stem : 'sh';
}

/**
 * How the host types `command` to run it under a fresh Tool key
 * (`docs/specs/dor-tool.md` -> OSC 367), given the one-time launch id:
 * `dor __run-tool` redeems it and runs the command with `DOR_TOOL_KEY` in that
 * process's environment alone, so the shell never sees the key. A posix pane
 * hands it the command for its own shell's `-c` (`toolShell`); PowerShell, the
 * command's own words. Null where the line cannot carry the command whole (a
 * PowerShell pipeline, a variable), which then runs bare and unkeyed.
 *
 * Typed only into a shell that reports integration, which cmd never does: a
 * Session classified as cmd is a Windows one with no shell named, running
 * PowerShell.
 */
export function toolLaunchLine(kind: ShellCommandKind, shell: string | undefined, command: string): ((launch: string) => string) | null {
  if (kind === 'posix') return (launch) => `dor __run-tool ${launch} -- ${toolShell(shell)} -c ${quotePosixArg(command)}`;
  const legacy = withoutPowerShellLegacy(command);
  const words = legacy ?? command;
  if (!POWERSHELL_WORDS.test(words)) return null;
  const line = (launch: string) => {
    const wrapped = `dor __run-tool ${launch} -- ${words.replace(/^& /, '')}`;
    return legacy === null ? wrapped : withPowerShellLegacy(wrapped);
  };
  // Headers, matching, and persistence read the command back from the line.
  return withoutToolLaunch(line('0'.repeat(32))) === command ? line : null;
}

/** A launch line's id and bare command, the text before its wrapper kept and
 *  a line cut short read as far as it goes; null for text with no wrapper. */
export function parseToolLaunchLine(text: string): { launch: string; command: string } | null {
  const wrapper = LAUNCH_WRAPPER.exec(text);
  if (!wrapper) return null;
  const rest = text.slice(wrapper.index + wrapper[0].length);
  const command = wrapper[2]
    // The one word `quotePosixArg` wrote: quoted runs and escaped characters.
    ? rest.replace(/'([^']*)'?|\\(.?)/gs, (_, quoted?: string, escaped?: string) => quoted ?? escaped!)
    : rest.startsWith("'") ? `& ${rest}` : rest;
  return { launch: wrapper[1], command: text.slice(0, wrapper.index) + command };
}

/** A reported command line or title as the user knows it: without a launch
 *  line's wrapper, so headers, matching, and persistence see the bare command. */
export function withoutToolLaunch(text: string): string {
  return parseToolLaunchLine(text)?.command ?? text;
}
