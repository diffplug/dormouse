import { describe, expect, it } from 'vitest';
import { TerminalProtocolParser } from './terminal-protocol';
import { parseToolLaunchLine, toolLaunchLine, withoutToolLaunch } from './tool-launch-line';

const LAUNCH = '0123456789abcdef0123456789abcdef';

describe('a Tool launch line', () => {
  it('reads back the id and bare command it was built from, in each shell that runs Tools', () => {
    for (const kind of ['posix', 'powershell', 'cmd'] as const) {
      const line = toolLaunchLine(kind, LAUNCH, "dor __view-file '/a; b.md'");
      expect(parseToolLaunchLine(line)).toEqual({ launch: LAUNCH, command: "dor __view-file '/a; b.md'" });
    }
    // A Windows Session with no shell named classifies as cmd and runs PowerShell.
    expect(toolLaunchLine('cmd', LAUNCH, 'x')).toBe(toolLaunchLine('powershell', LAUNCH, 'x'));
    expect(parseToolLaunchLine('export DOR_TOOL_KEY="$(dor __tool-key nothex)"; x')).toBeNull();
    expect(withoutToolLaunch('pnpm dev')).toBe('pnpm dev');
  });

  it('reports the bare command as the shell\'s command line', () => {
    const line = toolLaunchLine('posix', LAUNCH, 'pnpm dev');
    const { events } = new TerminalProtocolParser().process(`\x1b]633;E;${line.replace(/;/g, '\\x3b')}\x07`);
    expect(events).toEqual([{ kind: 'semantic', event: { type: 'commandLine', commandLine: 'pnpm dev' } }]);
  });
});
