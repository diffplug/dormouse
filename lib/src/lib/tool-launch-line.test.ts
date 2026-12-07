import { describe, expect, it } from 'vitest';
import { TerminalProtocolParser } from './terminal-protocol';
import { isReportedCommandLine } from './osc-sanitize';
import { keyedShell, parseToolLaunchLine, rememberToolLaunch, toolLaunchLine, withoutToolLaunch, type KeyedShell } from './tool-launch-line';

const LAUNCH = '0123456789abcdef0123456789abcdef';
/** `text` as a shell's `OSC 633;E` command line reports it. */
const reported = (text: string) => `\x1b]633;E;${text.replace(/[;\\]/g, (c) => `\\x${c.charCodeAt(0).toString(16)}`)}\x07`;

describe('a Tool launch line', () => {
  it('follows the family of the shell the Session started, whatever integration reports, and is bare where that is unknown', () => {
    const cases: [Parameters<typeof keyedShell>, KeyedShell | null][] = [
      [['posix', '/bin/zsh'], 'posix'],
      [['posix', 'C:\\Windows\\System32\\wsl.exe'], 'posix'],
      [['posix', '/opt/homebrew/bin/fish'], 'fish'],
      [['powershell', 'pwsh.exe'], 'powershell'],
      [['cmd', 'cmd.exe'], 'cmd'],
      // A Windows Session naming no shell runs the host's cmd.
      [['cmd', undefined], 'cmd'],
      // Elsewhere it runs the host's login shell, which the window cannot see.
      [['posix', undefined], null],
    ];
    for (const [args, shell] of cases) expect(keyedShell(...args), JSON.stringify(args)).toBe(shell);
  });

  it('reads back the id and bare command it was built from, in every shell', () => {
    const commands = ["dor __view-file '/a; b.md'", 'a | b && c', `it's \\ "here" (1) 100%`, '& { x; y }'];
    for (const shell of ['posix', 'fish', 'powershell', 'cmd'] as const) {
      for (const command of commands) {
        expect(parseToolLaunchLine(toolLaunchLine(shell, LAUNCH, command)), `${shell}: ${command}`).toEqual({ launch: LAUNCH, command });
      }
    }
    expect(parseToolLaunchLine(`export DOR_TOOL_KEY="$(dor __tool-key nothex)"; x`)).toBeNull();
    // The key's statement alone, as bash reports it with history off, holds no command.
    expect(parseToolLaunchLine(`export DOR_TOOL_KEY="$(dor __tool-key ${LAUNCH})"`)).toEqual({ launch: LAUNCH, command: '' });
    expect(withoutToolLaunch('pnpm dev')).toBe('pnpm dev');
  });

  it('reports the bare command as the shell\'s command line, a title, and a report cut short', () => {
    const { events } = new TerminalProtocolParser().process(reported(toolLaunchLine('posix', LAUNCH, 'pnpm dev && open x')));
    expect(events).toEqual([{ kind: 'semantic', event: { type: 'commandLine', commandLine: 'pnpm dev && open x' } }]);
    const long = `vite --base '/${'x'.repeat(9000)}'`;
    const cut = new TerminalProtocolParser().process(reported(toolLaunchLine('cmd', LAUNCH, long))).events;
    const commandLine = (cut[0] as { event: { commandLine: string } }).event.commandLine;
    expect(long.startsWith(commandLine)).toBe(true);
    const title = new TerminalProtocolParser().process(`\x1b]2;ned@mac: ${toolLaunchLine('fish', LAUNCH, 'pnpm dev')}\x07`).events;
    expect(title).toEqual([{ kind: 'semantic', event: { type: 'title', title: { title: 'ned@mac: pnpm dev', source: 'osc2', updatedAt: 0 } } }]);
    // fish's default title shortens the line past its launch id.
    expect(new TerminalProtocolParser().process('\x1b]2;set -gx DOR_TOOL_KEY ~/repo\x07').events).toEqual([]);
  });

  it('reads a report naming a launch this window typed as its whole command', () => {
    const launch = 'fedcba9876543210fedcba9876543210';
    // 2,049 characters, of which 2,042 are escaped in a report: past the
    // decoder's budget with the key's statement before it.
    const command = `view '${';'.repeat(2042)}'`;
    rememberToolLaunch(launch, command);
    const commandLine = (text: string) => (new TerminalProtocolParser().process(reported(text)).events[0] as { event: { commandLine: string } } | undefined)?.event.commandLine;
    // The key's statement alone (bash with history off), and a report its prefix cut short.
    expect(isReportedCommandLine(commandLine(`export DOR_TOOL_KEY="$(dor __tool-key ${launch})"`), command)).toBe(true);
    expect(isReportedCommandLine(commandLine(toolLaunchLine('posix', launch, command)), command)).toBe(true);
    // Unknown to this window, the statement alone reports no command.
    expect(commandLine(`export DOR_TOOL_KEY="$(dor __tool-key ${LAUNCH})"`)).toBeUndefined();
  });
});
