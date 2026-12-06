import { describe, expect, it } from 'vitest';
import { TerminalProtocolParser } from './terminal-protocol';
import { keyedShell, parseToolLaunchLine, toolLaunchLine, withoutToolLaunch, type KeyedShell } from './tool-launch-line';

const LAUNCH = '0123456789abcdef0123456789abcdef';
/** `text` as a shell's `OSC 633;E` command line reports it. */
const reported = (text: string) => `\x1b]633;E;${text.replace(/[;\\]/g, (c) => `\\x${c.charCodeAt(0).toString(16)}`)}\x07`;

describe('a Tool launch line', () => {
  it('sets the key in the pane\'s own shell, then types the command as it is', () => {
    expect(toolLaunchLine('posix', LAUNCH, "pnpm dev && echo 'ok'"))
      .toBe(`export DOR_TOOL_KEY="$(dor __tool-key ${LAUNCH})"; pnpm dev && echo 'ok'`);
    expect(toolLaunchLine('fish', LAUNCH, 'pnpm dev; and open x'))
      .toBe(`set -gx DOR_TOOL_KEY (dor __tool-key ${LAUNCH}); pnpm dev; and open x`);
    expect(toolLaunchLine('powershell', LAUNCH, "& { $PSNativeCommandArgumentPassing = 'Legacy'; & 'C:\\My Tools\\view.exe' 'a\"b' }"))
      .toBe(`$env:DOR_TOOL_KEY = (dor __tool-key ${LAUNCH}); & { $PSNativeCommandArgumentPassing = 'Legacy'; & 'C:\\My Tools\\view.exe' 'a"b' }`);
    // cmd: cleared, set in a block of its own, the command outside any block,
    // then cleared, so a `)`, `&`, `%`, or quote in the command stays the command's.
    expect(toolLaunchLine('cmd', LAUNCH, 'view "a (1).md" & echo 100% done)'))
      .toBe(`set "DOR_TOOL_KEY=" & (for /f "delims=" %k in ('dor __tool-key ${LAUNCH}') do @set "DOR_TOOL_KEY=%k") & view "a (1).md" & echo 100% done) & set "DOR_TOOL_KEY="`);
  });

  it('keys an integrated shell in its own syntax, and cmd without integration', () => {
    const cases: [Parameters<typeof keyedShell>, KeyedShell | null][] = [
      [['posix', '/bin/zsh', true], 'posix'],
      [['posix', undefined, true], 'posix'],
      [['posix', 'C:\\Windows\\System32\\wsl.exe', true], 'posix'],
      [['posix', '/opt/homebrew/bin/fish', true], 'fish'],
      [['powershell', 'pwsh.exe', true], 'powershell'],
      [['cmd', 'cmd.exe', false], 'cmd'],
      // A Session with no shell named classifies as cmd; one that reports integration runs PowerShell.
      [['cmd', undefined, true], 'powershell'],
      [['posix', '/bin/bash', false], null],
      [['powershell', 'pwsh.exe', false], null],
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
    expect(parseToolLaunchLine(`export DOR_TOOL_KEY="$(dor __tool-key ${LAUNCH})"`)).toBeNull();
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
  });
});
