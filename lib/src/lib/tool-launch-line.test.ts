import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { TerminalProtocolParser } from './terminal-protocol';
import { keyedShell, parseToolLaunchLine, toolLaunchLine, withoutToolLaunch, type KeyedShell } from './tool-launch-line';

const LAUNCH = '0123456789abcdef0123456789abcdef';
const KEY = 'Kx7_-Kx7_-Kx7_-Kx7_-Kx';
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

  it('reads bash\'s report of the key\'s statement alone as the command it was typed with', () => {
    // bash with history off reports `$BASH_COMMAND`, the line's first command.
    const statement = `export DOR_TOOL_KEY="$(dor __tool-key ${LAUNCH})"`;
    expect(parseToolLaunchLine(statement)).toEqual({ launch: LAUNCH, command: null });
    expect(withoutToolLaunch(statement, { launch: LAUNCH, command: 'pnpm dev' })).toBe('pnpm dev');
    expect(withoutToolLaunch(statement, { launch: 'f'.repeat(32), command: 'pnpm dev' })).toBe(statement);
  });
});

/** The first of `candidates` this machine has, or null. */
const findShell = (...candidates: string[]) => candidates.find((candidate) => existsSync(candidate)) ?? null;

describe('a Tool launch line in a real shell', () => {
  // A `dor` that redeems LAUNCH alone, as the host's would once.
  const bin = mkdtempSync(join(tmpdir(), 'tool-launch-line-'));
  writeFileSync(join(bin, 'dor'), `#!/bin/sh\n[ "$1" = __tool-key ] && [ "$2" = ${LAUNCH} ] && { echo ${KEY}; exit 0; }\necho 'dor: unknown or spent Tool launch' >&2\nexit 1\n`);
  chmodSync(join(bin, 'dor'), 0o755);
  afterAll(() => rmSync(bin, { recursive: true, force: true }));
  const fish = findShell('/opt/homebrew/bin/fish', '/usr/local/bin/fish', '/usr/bin/fish');
  const shells: [string, string | null, KeyedShell, string, string[]][] = [
    ['bash', findShell('/bin/bash', '/usr/bin/bash'), 'posix', 'k() { echo "key=$DOR_TOOL_KEY"; }', []],
    ['zsh', findShell('/bin/zsh', '/usr/bin/zsh'), 'posix', 'k() { echo "key=$DOR_TOOL_KEY"; }', ['-f']],
    ['fish', fish, 'fish', 'function k; echo "key=$DOR_TOOL_KEY"; end', ['--no-config']],
    // fish >= 4 reads the posix form too: a fish login shell with no shell named.
    ['fish, given the posix form', fish, 'posix', 'function k; echo "key=$DOR_TOOL_KEY"; end', ['--no-config']],
  ];
  for (const [name, shell, syntax, define, flags] of shells) {
    it.skipIf(!shell)(`runs a function and a pipeline under the key in ${name}, and keyless for a spent id`, () => {
      const run = (launch: string) => spawnSync(shell!, [...flags, '-c', `${define}\n${toolLaunchLine(syntax, launch, 'k | cat')}`], {
        encoding: 'utf8', env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, DOR_TOOL_KEY: 'stale' },
      });
      expect(run(LAUNCH).stdout).toBe(`key=${KEY}\n`);
      const spent = run('f'.repeat(32));
      expect(spent.stdout).toBe('key=\n');
      expect(spent.stderr).toContain('unknown or spent Tool launch');
    });
  }
});
