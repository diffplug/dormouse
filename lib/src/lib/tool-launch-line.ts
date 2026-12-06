import type { ShellCommandKind } from 'dor/commands/shell-quote';

/**
 * The line the host types to run a Tool with its run's key
 * (`docs/specs/dor-tool.md` -> OSC 367): the shell redeems the one-time
 * `launch` id with `dor __tool-key` and exports the key as `DOR_TOOL_KEY`
 * ahead of `command`, so only the id, never the key, is ever echoed. A failed
 * redemption leaves the key empty and runs the command anyway.
 *
 * Typed only into a shell that reported integration, which cmd never does: a
 * Windows Session with no shell named classifies as `cmd` but runs PowerShell.
 */
export function toolLaunchLine(kind: ShellCommandKind, launch: string, command: string): string {
  return kind === 'posix'
    ? `export DOR_TOOL_KEY="$(dor __tool-key ${launch})"; ${command}`
    : `$env:DOR_TOOL_KEY = dor __tool-key ${launch}; ${command}`;
}

const LAUNCH_LINE = /^(?:export DOR_TOOL_KEY="\$\(dor __tool-key ([0-9a-f]{32})\)"|\$env:DOR_TOOL_KEY = dor __tool-key ([0-9a-f]{32})); (.*)$/s;

/** A launch line's id and bare command; null for any other line. */
export function parseToolLaunchLine(line: string): { launch: string; command: string } | null {
  const match = LAUNCH_LINE.exec(line);
  return match ? { launch: match[1] ?? match[2], command: match[3] } : null;
}

/** A reported command line as the user knows it: without a launch line's
 *  prefix, so headers, matching, and persistence see the bare command. */
export function withoutToolLaunch(commandLine: string): string {
  return parseToolLaunchLine(commandLine)?.command ?? commandLine;
}
