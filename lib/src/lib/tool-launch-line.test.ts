import { describe, expect, it } from 'vitest';
import { buildShellCommandForKind } from 'dor/commands/shell-quote';
import { TerminalProtocolParser } from './terminal-protocol';
import { parseToolLaunchLine, toolLaunchLine, withoutToolLaunch } from './tool-launch-line';

const LAUNCH = '0123456789abcdef0123456789abcdef';

describe('a Tool launch line', () => {
  it('wraps the command in dor __run-tool, where the shell never sees the key', () => {
    expect(toolLaunchLine('posix', LAUNCH, "pnpm dev && echo 'ok'"))
      .toBe(`dor __run-tool ${LAUNCH} -- sh -c 'pnpm dev && echo '\\''ok'\\'''`);
    expect(toolLaunchLine('powershell', LAUNCH, "& 'C:\\My Tools\\view.exe' a.md"))
      .toBe(`dor __run-tool ${LAUNCH} -- 'C:\\My Tools\\view.exe' a.md`);
    // A Windows Session with no shell named classifies as cmd and runs PowerShell.
    expect(toolLaunchLine('cmd', LAUNCH, 'x')).toBe(toolLaunchLine('powershell', LAUNCH, 'x'));
  });

  it('reads back the id and bare command it was built from', () => {
    const commands = {
      posix: ["dor __view-file '/a; b.md'", 'pnpm dev', `it's \\ "here"`, buildShellCommandForKind('posix', ['a b', "c'd", ''])],
      powershell: ["dor __view-file '/a; b.md'", buildShellCommandForKind('powershell', ['C:\\x y\\t.exe', 'a"b', '']), "npm run 'it''s'", `program "it's (1).txt" "\\\\host\\c$\\"`, buildShellCommandForKind('powershell', ['view', 'it\u2019s.md'])],
    } as const;
    for (const [kind, list] of Object.entries(commands)) {
      for (const command of list) {
        const line = toolLaunchLine(kind as 'posix' | 'powershell', LAUNCH, command);
        expect(line, command).not.toBeNull();
        expect(parseToolLaunchLine(line!)).toEqual({ launch: LAUNCH, command });
      }
    }
    expect(parseToolLaunchLine('dor __run-tool nothex -- sh -c x')).toBeNull();
    expect(withoutToolLaunch('pnpm dev')).toBe('pnpm dev');
  });

  it('runs a PowerShell command it cannot take whole bare', () => {
    for (const command of ['npm i; npm run dev', 'Get-Item $HOME', "'x' y", 'a | b', 'echo "$HOME"', 'echo "a`"b"', "echo 'it\u2019s'"]) {
      expect(toolLaunchLine('powershell', LAUNCH, command), command).toBeNull();
    }
  });

  it('reports the bare command as the shell\'s command line, the whole line bash falls back to included', () => {
    const line = toolLaunchLine('posix', LAUNCH, 'pnpm dev && open x')!;
    const { events } = new TerminalProtocolParser().process(`\x1b]633;E;${line.replace(/[;\\]/g, (c) => `\\x${c.charCodeAt(0).toString(16)}`)}\x07`);
    expect(events).toEqual([{ kind: 'semantic', event: { type: 'commandLine', commandLine: 'pnpm dev && open x' } }]);
  });
});
