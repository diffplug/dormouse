import { describe, expect, it } from 'vitest';
import { buildShellCommandForKind, type ShellCommandKind } from 'dor/commands/shell-quote';
import { TerminalProtocolParser } from './terminal-protocol';
import { parseToolLaunchLine, toolLaunchLine, withoutToolLaunch } from './tool-launch-line';

const LAUNCH = '0123456789abcdef0123456789abcdef';
const line = (kind: ShellCommandKind, command: string, shell?: string) => toolLaunchLine(kind, shell, command)?.(LAUNCH) ?? null;
/** `text` as a shell's `OSC 633;E` command line reports it. */
const reported = (text: string) => `\x1b]633;E;${text.replace(/[;\\]/g, (c) => `\\x${c.charCodeAt(0).toString(16)}`)}\x07`;

describe('a Tool launch line', () => {
  it('wraps the command in dor __run-tool, where the shell never sees the key', () => {
    expect(line('posix', "pnpm dev && echo 'ok'", '/bin/zsh'))
      .toBe(`dor __run-tool ${LAUNCH} -- zsh -c 'pnpm dev && echo '\\''ok'\\'''`);
    expect(line('powershell', "& 'C:\\My Tools\\view.exe' a.md"))
      .toBe(`dor __run-tool ${LAUNCH} -- 'C:\\My Tools\\view.exe' a.md`);
    // A Windows Session with no shell named classifies as cmd and runs PowerShell.
    expect(line('cmd', 'x')).toBe(line('powershell', 'x'));
  });

  it('runs a posix command under the pane\'s own shell, sh where that is unknown', () => {
    const shells = {
      '/bin/bash': 'bash', '/opt/homebrew/bin/fish': 'fish', 'C:\\Program Files\\Git\\bin\\bash.exe': 'bash',
      'C:\\Windows\\System32\\wsl.exe': 'bash', '/bin/ksh': 'sh', '': 'sh',
    };
    for (const [shell, runs] of Object.entries(shells)) {
      expect(line('posix', 'pnpm dev', shell || undefined), shell).toBe(`dor __run-tool ${LAUNCH} -- ${runs} -c 'pnpm dev'`);
    }
  });

  it('reads back the id and bare command it was built from', () => {
    const commands = {
      posix: ["dor __view-file '/a; b.md'", 'pnpm dev', `it's \\ "here"`, buildShellCommandForKind('posix', ['a b', "c'd", ''])],
      powershell: ["dor __view-file '/a; b.md'", buildShellCommandForKind('powershell', ['C:\\x y\\t.exe', 'a"b', '']), "npm run 'it''s'", `program "it's (1).txt" "\\\\host\\c$\\"`, buildShellCommandForKind('powershell', ['view', 'it\u2019s.md'])],
    } as const;
    for (const [kind, list] of Object.entries(commands)) {
      for (const command of list) {
        const typed = line(kind as ShellCommandKind, command, '/bin/fish');
        expect(typed, command).not.toBeNull();
        expect(parseToolLaunchLine(typed!)).toEqual({ launch: LAUNCH, command });
      }
    }
    expect(parseToolLaunchLine('dor __run-tool nothex -- sh -c x')).toBeNull();
    expect(withoutToolLaunch('pnpm dev')).toBe('pnpm dev');
  });

  it('runs a PowerShell command it cannot take whole bare', () => {
    for (const command of ['npm i; npm run dev', 'Get-Item $HOME', "'x' y", 'a | b', 'echo "$HOME"', 'echo "a`"b"', "echo 'it\u2019s'", "bash -c 'x'"]) {
      expect(line('powershell', command), command).toBeNull();
    }
  });

  it('reports the bare command as the shell\'s command line, the whole line bash falls back to included', () => {
    const { events } = new TerminalProtocolParser().process(reported(line('posix', 'pnpm dev && open x', '/bin/bash')!));
    expect(events).toEqual([{ kind: 'semantic', event: { type: 'commandLine', commandLine: 'pnpm dev && open x' } }]);
  });

  it('never shows the wrapper, in a report cut short or a title a shell hook sets', () => {
    const long = `vite --base '/${'x'.repeat(5000)}'`;
    const { events } = new TerminalProtocolParser().process(reported(line('posix', long, '/bin/zsh')!));
    const commandLine = (events[0] as { event: { commandLine: string } }).event.commandLine;
    expect(long.startsWith(commandLine)).toBe(true);
    const title = new TerminalProtocolParser().process(`\x1b]2;ned@mac: ${line('posix', 'pnpm dev', '/bin/zsh')}\x07`).events;
    expect(title).toEqual([{ kind: 'semantic', event: { type: 'title', title: { title: 'ned@mac: pnpm dev', source: 'osc2', updatedAt: 0 } } }]);
  });
});
