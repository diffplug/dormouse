import { describe, expect, it } from 'vitest';
import { TerminalProtocolParser } from './terminal-protocol';
import { keyedShell, mayEchoLaunch, parseToolLaunchLine, squeezed, toolLaunchLine, withoutToolLaunch, type KeyedShell } from './tool-launch-line';

const LAUNCH = '0123456789abcdef0123456789abcdef';
/** `text` as a shell's `OSC 633;E` command line reports it. */
const reported = (text: string) => `\x1b]633;E;${text.replace(/[;\\]/g, (c) => `\\x${c.charCodeAt(0).toString(16)}`)}\x07`;

describe('a Tool launch line', () => {
  it('follows the family of the shell the host started, and is bare where it names none', () => {
    const cases: [string | undefined, KeyedShell | null][] = [
      ['/bin/zsh', 'posix'],
      ['/bin/bash', 'posix'],
      ['C:\\Windows\\System32\\wsl.exe', 'posix'],
      ['/opt/homebrew/bin/fish', 'fish'],
      ['pwsh.exe', 'powershell'],
      ['C:\\Windows\\System32\\cmd.exe', 'cmd'],
      [undefined, null],
    ];
    for (const [shell, family] of cases) expect(keyedShell(shell), String(shell)).toBe(family);
  });

  it('reads back the id and bare command it was built from, in every shell', () => {
    const commands = ["dor __view-file '/a; b.md'", 'a | b && c', `it's \\ "here" (1) 100%`, '& { x; y }'];
    for (const shell of ['posix', 'fish', 'powershell', 'cmd'] as const) {
      for (const command of commands) {
        expect(parseToolLaunchLine(toolLaunchLine(shell, LAUNCH, command)), `${shell}: ${command}`).toEqual({ launch: LAUNCH, head: '', command });
      }
    }
    expect(parseToolLaunchLine(`export DOR_TOOL_KEY="$(dor __tool-key nothex)"; x`)).toBeNull();
    // The key's statement alone, as bash reports it with history off, holds no command.
    expect(parseToolLaunchLine(`export DOR_TOOL_KEY="$(dor __tool-key ${LAUNCH})"`)).toEqual({ launch: LAUNCH, head: '', command: '' });
    expect(withoutToolLaunch('pnpm dev')).toBe('pnpm dev');
  });

  it('reports the bare command as the shell\'s command line and a title, and names its launch for the owner', () => {
    const [line] = new TerminalProtocolParser().process(reported(toolLaunchLine('posix', LAUNCH, 'pnpm dev && open x'))).events;
    expect(line).toMatchObject({ kind: 'toolLaunchLine', launch: LAUNCH, event: { type: 'commandLine', commandLine: 'pnpm dev && open x' } });
    const [title] = new TerminalProtocolParser().process(`\x1b]2;ned@mac: ${toolLaunchLine('fish', LAUNCH, 'pnpm dev')}\x07`).events;
    expect(title).toMatchObject({ kind: 'toolLaunchLine', event: { type: 'title', title: { title: 'ned@mac: pnpm dev', source: 'osc2' } } });
    // The owner reads it as the whole command of the launch it names.
    expect(title.kind === 'toolLaunchLine' && title.read('pnpm dev --port 1')).toMatchObject({ title: { title: 'ned@mac: pnpm dev --port 1' } });
    // fish's default title shortens the line past its launch id; a file's own name shows.
    expect(new TerminalProtocolParser().process('\x1b]2;set -gx DOR_TOOL_KEY ~/repo\x07').events).toEqual([]);
    expect(new TerminalProtocolParser().process('\x1b]2;vim DOR_TOOL_KEY.md\x07').events).toMatchObject([{ event: { title: { title: 'vim DOR_TOOL_KEY.md' } } }]);
  });

  it('takes the echo of its line, bare or keyed, however it is split, and nothing after it', () => {
    const command = 'view /repo/a.md';
    for (const line of [command, toolLaunchLine('cmd', LAUNCH, command), toolLaunchLine('posix', LAUNCH, command)]) {
      for (let at = 0; at <= line.length; at += 1) expect(mayEchoLaunch(squeezed(line.slice(0, at)), command), line.slice(0, at)).toBe(true);
      expect(mayEchoLaunch(squeezed(`${line}\r\n# a`), command)).toBe(false);
    }
  });
});
