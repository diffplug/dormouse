import { afterEach, describe, expect, it } from 'vitest';
import { collectTerminalSemanticEvents, TerminalProtocolParser } from './terminal-protocol';
import { parseReplay, setReplayLocalHost } from './platform/replay-parse';
import {
  applyLiveTerminalSemanticEvents,
  applyTerminalSemanticEvents,
  getInheritableCwd,
  countRunningSessions,
  fillTerminalProcessCwd,
  getTerminalPaneState,
  getTerminalPaneStateSnapshot,
  hasLaunchPrompt,
  recordTerminalOutput,
  recordTerminalUserInput,
  removeTerminalPaneState,
  resetTerminalPaneState,
  seedLaunchedCommand,
  seedPromptShapeFromScrollback,
  seedTerminalManualCwd,
  setTerminalUserTitle,
} from './terminal-state-store';
import { DEFAULT_IDLE_TITLE, surfaceRunsCommand, UNNAMED_PANEL_TITLE } from './terminal-state';
import { registry, type TerminalEntry } from './terminal-store';
import { toolLaunchLine } from './tool-launch-line';

const LAUNCH = '0123456789abcdef0123456789abcdef';

const PROMPT = 'user@host repo % ';

// A reader that always renders `PROMPT + command` (what the shell would have on
// screen at submit time). Pass a different rendered line to simulate recall etc.
function lineReader(renderedLine: string | null) {
  return { readLine: () => renderedLine };
}

// Learn the prompt shape (as if the shell drew a bare prompt) and submit
// `command`, rendering `PROMPT + command` in the buffer.
function submit(id: string, command: string): void {
  recordTerminalOutput(id, PROMPT);
  recordTerminalUserInput(id, '\r', lineReader(`${PROMPT}${command}`));
}

describe('terminal semantic state store command input fallback', () => {
  afterEach(() => {
    removeTerminalPaneState('pane');
    removeTerminalPaneState('pane-a');
    removeTerminalPaneState('pane-b');
  });

  it('promotes a submitted prompt line into the current command immediately', () => {
    submit('pane', 'lazygit');

    expect(getTerminalPaneState('pane').currentCommand).toMatchObject({
      rawCommandLine: 'lazygit',
      displayCommand: 'lazygit',
      source: 'user_input',
    });
    expect(getTerminalPaneState('pane').activity).toEqual({ kind: 'running' });
  });

  it('returns to idle when the next prompt arrives without a command finish event', () => {
    submit('pane', 'lazygit');
    applyTerminalSemanticEvents('pane', [{ type: 'promptStart' }]);

    const state = getTerminalPaneState('pane');
    expect(state.currentCommand).toBeNull();
    expect(state.activity).toEqual({ kind: 'prompt' });
  });

  it('reads a keyed launch line submitted at a cmd prompt as its bare command', () => {
    recordTerminalOutput('pane', 'C:\\repo>');
    recordTerminalUserInput('pane', '\r', lineReader(`C:\\repo>${toolLaunchLine('cmd', LAUNCH, 'view "a (1).md" & echo 100%')}`));
    expect(getTerminalPaneState('pane').currentCommand?.rawCommandLine).toBe('view "a (1).md" & echo 100%');
  });

  it('takes cmd\'s directory from its drive-path prompt, and ends the run it read when that prompt returns', () => {
    registry.set('pane', { shellKind: 'cmd' } as TerminalEntry);
    try {
      recordTerminalOutput('pane', 'Microsoft Windows\r\n\r\nC:\\repo>');
      expect(getTerminalPaneState('pane').cwd?.path).toBe('C:\\repo');
      recordTerminalUserInput('pane', '\r', lineReader('C:\\repo>view a.md'));
      recordTerminalOutput('pane', '\r\n# a\r\n\r\nC:\\repo\\docs>');
      const state = getTerminalPaneState('pane');
      expect([state.currentCommand, state.lastCommand?.rawCommandLine, state.cwd?.path]).toEqual([null, 'view a.md', 'C:\\repo\\docs']);
    } finally {
      registry.delete('pane');
    }
  });

  it('learns a cmd prompt in a directory deeper than any other prompt may be long', () => {
    registry.set('pane', { shellKind: 'cmd' } as TerminalEntry);
    try {
      const deep = `C:\\${'nested\\'.repeat(40)}repo`;
      recordTerminalOutput('pane', `Microsoft Windows\r\n\r\n${deep}>`);
      expect([hasLaunchPrompt('pane'), getTerminalPaneState('pane').cwd?.path]).toEqual([true, deep]);
    } finally {
      registry.delete('pane');
    }
  });

  it('learns a cmd prompt that Windows OpenSSH prefixes with user@host', () => {
    registry.set('pane', { shellKind: 'cmd' } as TerminalEntry);
    try {
      recordTerminalOutput('pane', 'Microsoft Windows\r\n\r\nme@devbox C:\\Users\\me>');
      expect([hasLaunchPrompt('pane'), getTerminalPaneState('pane').cwd?.path]).toEqual([true, 'C:\\Users\\me']);
      recordTerminalUserInput('pane', '\r', lineReader('me@devbox C:\\Users\\me>view a.md'));
      expect(getTerminalPaneState('pane').currentCommand?.rawCommandLine).toBe('view a.md');
    } finally {
      registry.delete('pane');
    }
  });

  it('retires the keystroke fallback once the shell emits real OSC command boundaries', () => {
    // Shell integration draws its first prompt before any command is typed.
    applyTerminalSemanticEvents('pane', [{ type: 'promptStart' }]);
    // The user then runs a command; OSC drives it, the keystroke path must not.
    submit('pane', 'lazygit');

    expect(getTerminalPaneState('pane').currentCommand).toBeNull();
  });

  it('lets the OSC command-start win instead of double-counting with keystrokes', () => {
    applyTerminalSemanticEvents('pane', [{ type: 'commandStart', source: 'osc633_boundaries' }]);
    submit('pane', 'lazygit');

    // currentCommand stays the OSC-sourced one; no user_input command is layered on.
    expect(getTerminalPaneState('pane').currentCommand?.source).toBe('osc633_boundaries');
  });

  it('keeps the keystroke fallback alive across its own synthesized prompt markers', () => {
    submit('pane', 'first');
    // The heuristic itself emits promptStart/promptEnd here — that must not be
    // mistaken for shell integration and silence the fallback.
    recordTerminalOutput('pane', '\r\nuser@host repo % ');
    submit('pane', 'second');

    expect(getTerminalPaneState('pane').currentCommand).toMatchObject({
      source: 'user_input',
      rawCommandLine: 'second',
    });
  });

  it('returns to idle when prompt-looking output follows a user-input command', () => {
    submit('pane', 'lazygit');
    recordTerminalOutput('pane', '\x1b[?1049l\r\nuser@host repo % ');

    const state = getTerminalPaneState('pane');
    expect(state.currentCommand).toBeNull();
    expect(state.activity).toEqual({ kind: 'editing' });
  });

  it('does not treat arbitrary command output as a returned prompt', () => {
    submit('pane', 'lazygit');
    recordTerminalOutput('pane', 'loading repositories...\r\n');

    expect(getTerminalPaneState('pane').currentCommand?.displayCommand).toBe('lazygit');
  });

  it('does not match command output that merely ends in a prompt-shaped suffix', () => {
    submit('pane', 'lazygit');
    recordTerminalOutput('pane', '\r\nstep 1: 50% complete\r\nstep 2: 95% \r\n');

    expect(getTerminalPaneState('pane').currentCommand?.displayCommand).toBe('lazygit');
  });

  it('does not read a half-arrived title OSC as a returned prompt', () => {
    // The 1024-char tail this detector reads cuts mid-sequence routinely, and a
    // title that carries the prompt string would otherwise land as the last
    // visible line and flip a running command back to idle.
    submit('pane', 'lazygit');
    recordTerminalOutput('pane', 'still working\r\n\x1b]0;user@host:~/repo$ ');

    expect(getTerminalPaneState('pane').currentCommand?.displayCommand).toBe('lazygit');
  });

  it('keeps chunked inline-image payloads out of the prompt window', () => {
    // End to end over the real boundary: raw PTY bytes through the parser, its
    // `textData` into the store, exactly as `wirePtyEvents` wires them.
    const parser = new TerminalProtocolParser();
    const feed = (raw: string) => {
      const parsed = parser.process(raw);
      // The heuristic is offered no part of an image, however it is chunked.
      recordTerminalOutput('pane', parsed.textData);
      return parsed.textData;
    };

    submit('pane', 'lazygit');
    // Split so the middle chunk carries no introducer of its own — the case a
    // stateless stripper cannot classify once the introducer leaves the window.
    expect(feed(`\x1bPq${'~'.repeat(1_200)}`)).toBe('');
    expect(feed('~~~~ user@host repo % ')).toBe('');
    expect(getTerminalPaneState('pane').currentCommand?.displayCommand).toBe('lazygit');

    // Ground text resumes at the terminator, and the real prompt still lands.
    expect(feed(`\x1b\\\r\n${PROMPT}`)).toBe(`\r\n${PROMPT}`);
    expect(getTerminalPaneState('pane').currentCommand).toBeNull();
  });

  it('still sees a real prompt trailed by a half-arrived title OSC', () => {
    submit('pane', 'lazygit');
    recordTerminalOutput('pane', '\r\nuser@host repo % \x1b]0;~/re');

    expect(getTerminalPaneState('pane').currentCommand).toBeNull();
  });

  it('ignores prompt-shaped lines emitted inside the alt-screen buffer', () => {
    submit('pane', 'lazygit');
    recordTerminalOutput(
      'pane',
      '\x1b[?1049h\r\nuser@host repo $ rendered by tui\r\nmore tui output',
    );

    expect(getTerminalPaneState('pane').currentCommand?.displayCommand).toBe('lazygit');
  });

  it.each(['\x1b[?1049', '\x1b[?1047', '\x9b?47', '\x1b[?25;1049'])('keeps long chunked alternate-screen output out of the prompt heuristic (%s)', (mode) => {
    submit('pane', 'lazygit');
    // Split the mode sequence itself, then force its introducer out of the
    // old 1024-character window before drawing a prompt-shaped TUI line.
    for (const char of `${mode}h`) recordTerminalOutput('pane', char);
    recordTerminalOutput('pane', 'x'.repeat(2_000));
    recordTerminalOutput('pane', `\r\n${PROMPT}`);
    expect(getTerminalPaneState('pane').currentCommand?.displayCommand).toBe('lazygit');
    for (const char of `${mode}l`) recordTerminalOutput('pane', char);
    recordTerminalOutput('pane', `\r\n${PROMPT}`);
    expect(getTerminalPaneState('pane').currentCommand).toBeNull();
  });

  it('recognizes a returned prompt after RIS resets the alternate screen', () => {
    submit('pane', 'lazygit');
    recordTerminalOutput('pane', '\x1b[?1049h');
    recordTerminalOutput('pane', '\x1b');
    recordTerminalOutput('pane', `c${PROMPT}`);
    expect(getTerminalPaneState('pane').currentCommand).toBeNull();
  });

  it('seeds alternate-screen state on replay and clears it on reset', () => {
    seedPromptShapeFromScrollback('pane', `\x1b[?1049h${'x'.repeat(2_000)}\r\n${PROMPT}`);
    seedLaunchedCommand('pane', 'lazygit');
    recordTerminalOutput('pane', `\r\n${PROMPT}`);
    expect(getTerminalPaneState('pane').currentCommand?.displayCommand).toBe('lazygit');
    resetTerminalPaneState('pane');
    submit('pane', 'echo restored');
    recordTerminalOutput('pane', `\r\n${PROMPT}`);
    expect(getTerminalPaneState('pane').currentCommand).toBeNull();
  });

  it('does not resurrect a torn-down pane when a live semantic event arrives late', () => {
    const title = { type: 'title' as const, title: { title: 'vim', source: 'osc0' as const, updatedAt: 1 } };
    applyLiveTerminalSemanticEvents('pane', [title]);
    expect(getTerminalPaneStateSnapshot().has('pane')).toBe(false);
    registry.set('pane', {} as TerminalEntry);
    try {
      applyLiveTerminalSemanticEvents('pane', [title]);
      expect(getTerminalPaneState('pane').titleCandidates.osc0?.title).toBe('vim');
    } finally {
      registry.delete('pane');
    }
  });

  it('does not resurrect a disposed pane when a late process CWD arrives', () => {
    fillTerminalProcessCwd('pane', '/Users/me/project');
    expect(getTerminalPaneStateSnapshot().has('pane')).toBe(false);
  });

  it('seeds restored manual CWD after reset created a blank pane state', () => {
    resetTerminalPaneState('pane');

    seedTerminalManualCwd('pane', '/Users/me/project');

    expect(getTerminalPaneState('pane').cwd).toMatchObject({
      path: '/Users/me/project',
      source: 'manual',
    });
  });

  it('refuses to pin `<idle>` (or any title starting with `<idle>`) as a user title and reports the reason', () => {
    expect(setTerminalUserTitle('pane', DEFAULT_IDLE_TITLE)).toEqual({ accepted: false, reason: 'reserved' });
    expect(setTerminalUserTitle('pane', `${DEFAULT_IDLE_TITLE} npm run build`)).toEqual({ accepted: false, reason: 'reserved' });
    expect(setTerminalUserTitle('pane', `${DEFAULT_IDLE_TITLE}foo`)).toEqual({ accepted: false, reason: 'reserved' });
    expect(setTerminalUserTitle('pane', '   ')).toEqual({ accepted: false, reason: 'empty' });

    expect(getTerminalPaneState('pane').titleCandidates.user).toBeUndefined();

    expect(setTerminalUserTitle('pane', 'Production API')).toEqual({ accepted: true });
    expect(getTerminalPaneState('pane').titleCandidates.user?.title).toBe('Production API');
  });

  it('lets the user pin `<unnamed>` explicitly even though it is the default placeholder', () => {
    expect(setTerminalUserTitle('pane', UNNAMED_PANEL_TITLE)).toEqual({ accepted: true });
    expect(getTerminalPaneState('pane').titleCandidates.user?.title).toBe(UNNAMED_PANEL_TITLE);
  });

  it('keys prompt and command state by Session id', () => {
    recordTerminalOutput('pane-a', PROMPT);
    submit('pane-b', 'npm run build');

    recordTerminalUserInput('pane-a', '\r', lineReader(`${PROMPT}lazygit`));

    expect(getTerminalPaneState('pane-a').currentCommand).toMatchObject({
      rawCommandLine: 'lazygit',
      displayCommand: 'lazygit',
      source: 'user_input',
    });
    expect(getTerminalPaneState('pane-b').currentCommand?.rawCommandLine).toBe('npm run build');

    recordTerminalOutput('pane-a', '\r\nuser@host repo % ');

    expect(getTerminalPaneState('pane-a').currentCommand).toBeNull();
    expect(getTerminalPaneState('pane-a').activity).toEqual({ kind: 'editing' });
    expect(getTerminalPaneState('pane-b').activity).toEqual({ kind: 'running' });
  });

  it('applies process CWD only to the originating Session', () => {
    resetTerminalPaneState('pane-a');
    resetTerminalPaneState('pane-b');

    fillTerminalProcessCwd('pane-a', '/Users/me/project');

    expect(getTerminalPaneState('pane-a').cwd).toMatchObject({
      path: '/Users/me/project',
      source: 'process',
    });
    expect(getTerminalPaneState('pane-b').cwd).toBeNull();
  });
});

describe('terminal command input via rendered buffer', () => {
  afterEach(() => {
    removeTerminalPaneState('pane');
  });

  it('learns the shape from the first prompt and extracts a typed command', () => {
    recordTerminalOutput('pane', PROMPT); // cold-start prompt → learns the shape
    recordTerminalUserInput('pane', 'pnpm dev:website\r', lineReader(`${PROMPT}pnpm dev:website`));

    expect(getTerminalPaneState('pane').currentCommand?.rawCommandLine).toBe('pnpm dev:website');
  });

  it('recovers a history-recalled command — no keystrokes required', () => {
    recordTerminalOutput('pane', PROMPT);
    // Up-arrow then Enter: the command never arrives as keystrokes, but the
    // shell rendered it, so the reader supplies the full line.
    recordTerminalUserInput('pane', '\x1b[A', lineReader(`${PROMPT}pnpm dev:website`));
    recordTerminalUserInput('pane', '\r', lineReader(`${PROMPT}pnpm dev:website`));

    expect(getTerminalPaneState('pane').currentCommand?.rawCommandLine).toBe('pnpm dev:website');
  });

  it('captures flags appended to a recalled command', () => {
    recordTerminalOutput('pane', PROMPT);
    recordTerminalUserInput('pane', '\r', lineReader(`${PROMPT}pnpm dev:website --port 3000`));

    expect(getTerminalPaneState('pane').currentCommand?.rawCommandLine).toBe('pnpm dev:website --port 3000');
  });

  it('stays idle when no prompt shape has been learned yet', () => {
    recordTerminalUserInput('pane', 'lazygit\r', lineReader(`${PROMPT}lazygit`));

    expect(getTerminalPaneState('pane').currentCommand).toBeNull();
  });

  it('stays idle when the buffer is unreadable', () => {
    recordTerminalOutput('pane', PROMPT);
    recordTerminalUserInput('pane', 'lazygit\r', lineReader(null));

    expect(getTerminalPaneState('pane').currentCommand).toBeNull();
  });

  it('does not submit on a newline pasted inside a bracketed paste', () => {
    recordTerminalOutput('pane', PROMPT);
    recordTerminalUserInput('pane', '\x1b[200~line one\nline two\x1b[201~', lineReader(`${PROMPT}line one`));

    expect(getTerminalPaneState('pane').currentCommand).toBeNull();
  });

  it('seeds the shape from restored scrollback so the first command is titled', () => {
    // Reconnect to a live pty: the shell won't re-emit its prompt, so the shape
    // must come from the replayed scrollback that ends at the idle prompt.
    seedPromptShapeFromScrollback('pane', `earlier output\r\n${PROMPT}`);
    recordTerminalUserInput('pane', 'pnpm build\r', lineReader(`${PROMPT}pnpm build`));

    expect(getTerminalPaneState('pane').currentCommand?.rawCommandLine).toBe('pnpm build');
  });

  it('seeds through image payloads longer than the prompt scan window', () => {
    const image = `\x1b]1337;File=inline=1:${'A'.repeat(2_000)}\x07`;
    seedPromptShapeFromScrollback('pane', `earlier output\r\n${image}${PROMPT}`);
    recordTerminalUserInput('pane', 'pnpm build\r', lineReader(`${PROMPT}pnpm build`));

    expect(getTerminalPaneState('pane').currentCommand?.rawCommandLine).toBe('pnpm build');
  });

  it('detects a cmd.exe prompt (terminator with no trailing space) and titles the command', () => {
    recordTerminalOutput('pane', 'C:\\Users\\dormouse>');
    recordTerminalUserInput('pane', 'claude\r', lineReader('C:\\Users\\dormouse>claude'));

    expect(getTerminalPaneState('pane').currentCommand?.rawCommandLine).toBe('claude');
  });

  it('records a cmd.exe command submitted under win32-input-mode, reading the line from the screen', () => {
    recordTerminalOutput('pane', 'C:\\Users\\dormouse>');
    const reader = lineReader('C:\\Users\\dormouse>dir');
    for (const [vk, uc] of [[68, 100], [73, 105], [82, 114]]) {
      recordTerminalUserInput('pane', `\x1b[${vk};0;${uc};1;0;1_`, reader);
      recordTerminalUserInput('pane', `\x1b[${vk};0;${uc};0;0;1_`, reader);
    }
    expect(getTerminalPaneState('pane').currentCommand).toBeNull();
    recordTerminalUserInput('pane', '\x1b[13;28;13;1;0;1_', reader);

    expect(getTerminalPaneState('pane').currentCommand?.rawCommandLine).toBe('dir');
  });

  it('detects a Git Bash two-line prompt (bare `$ ` under a context line)', () => {
    recordTerminalOutput('pane', 'dormouse@PC MINGW64 /c/proj (main)\r\n$ ');
    recordTerminalUserInput('pane', 'claude\r', lineReader('$ claude'));

    expect(getTerminalPaneState('pane').currentCommand?.rawCommandLine).toBe('claude');
  });

  it('does not treat a bare `$ ` line without preceding context as a prompt', () => {
    recordTerminalOutput('pane', 'just some output\r\n$ ');
    recordTerminalUserInput('pane', 'claude\r', lineReader('$ claude'));

    expect(getTerminalPaneState('pane').currentCommand).toBeNull();
  });

  it('does not seed a shape when scrollback ends mid-output', () => {
    seedPromptShapeFromScrollback('pane', 'building ~/app...\r\n[1234/5678] compiling');
    recordTerminalUserInput('pane', 'pnpm build\r', lineReader(`${PROMPT}pnpm build`));

    expect(getTerminalPaneState('pane').currentCommand).toBeNull();
  });

  it('reads a prompt painted after a redraw, not welded to the output above it', () => {
    // The same seam `detectResumeCommand` guards against. Deleting the cursor
    // move leaves the single line `building...C:\Users\dormouse>`, which no longer
    // starts with a drive letter — so the anchored cmd.exe shape stops matching
    // and the pane never looks idle. Verified to return null without the
    // boundary strip.
    recordTerminalOutput('pane', 'building...\x1b[1;1HC:\\Users\\dormouse>');
    recordTerminalUserInput('pane', 'claude\r', lineReader('C:\\Users\\dormouse>claude'));

    expect(getTerminalPaneState('pane').currentCommand?.rawCommandLine).toBe('claude');
  });

  it('reads a prompt that clears to end-of-line after painting itself', () => {
    // The regression a bare boundary strip would introduce, and why the trailing
    // boundary is trimmed: `\x1b[K` closes the line, so splitting on it naively
    // leaves an empty last line and hides every self-clearing prompt. Verified to
    // return null with that trim removed.
    recordTerminalOutput('pane', 'C:\\Users\\dormouse>\x1b[K');
    recordTerminalUserInput('pane', 'claude\r', lineReader('C:\\Users\\dormouse>claude'));

    expect(getTerminalPaneState('pane').currentCommand?.rawCommandLine).toBe('claude');
  });

  it('synthesizes nothing more while the command it started is still running', () => {
    // The guard that keeps the fallback to one command at a time: typing into a
    // running program is not a submission, and the program's own output is not a
    // prompt line. Without it, the first Enter a TUI receives starts a second
    // command over the top of the one that is running.
    submit('pane', 'lazygit');
    const started = getTerminalPaneState('pane').currentCommand;
    expect(started?.rawCommandLine).toBe('lazygit');

    recordTerminalUserInput('pane', 'q\r', lineReader(`${PROMPT}q`));

    expect(getTerminalPaneState('pane').currentCommand).toBe(started);
  });

  it('stands down for good once a real boundary reports a command finishing', () => {
    // Why the guard above needs no `finished` arm: that activity is only ever
    // reached through `commandFinish`, which is itself an authentic boundary, so
    // per-pane retirement has already taken the pane by the time it is set.
    applyTerminalSemanticEvents('pane', [{ type: 'commandFinish', exitCode: 0 }]);
    expect(getTerminalPaneState('pane').activity).toEqual({ kind: 'finished', exitCode: 0 });

    recordTerminalOutput('pane', PROMPT);
    recordTerminalUserInput('pane', 'pnpm build\r', lineReader(`${PROMPT}pnpm build`));

    expect(getTerminalPaneState('pane').currentCommand).toBeNull();
  });

  it('still treats a real trailing newline as "no prompt yet"', () => {
    // The distinction the trim rests on. A genuine line break means nothing is
    // painted on the current line, and that must keep reading as "no prompt" —
    // a false positive here flips a running command back to idle.
    recordTerminalOutput('pane', 'building ~/app...\r\n');
    recordTerminalUserInput('pane', 'claude\r', lineReader('claude'));

    expect(getTerminalPaneState('pane').currentCommand).toBeNull();
  });
});

describe('countRunningSessions (quit-confirmation gate)', () => {
  afterEach(() => {
    removeTerminalPaneState('run-a');
    removeTerminalPaneState('run-b');
    removeTerminalPaneState('idle');
  });

  it('counts only sessions whose activity is running', () => {
    expect(countRunningSessions()).toBe(0);

    // A running command via OSC boundary.
    applyTerminalSemanticEvents('run-a', [{ type: 'commandStart', source: 'osc633_boundaries' }]);
    expect(countRunningSessions()).toBe(1);

    // A second running session.
    applyTerminalSemanticEvents('run-b', [{ type: 'commandStart', source: 'osc633_boundaries' }]);
    expect(countRunningSessions()).toBe(2);

    // An idle shell at a prompt does not count.
    applyTerminalSemanticEvents('idle', [{ type: 'promptStart' }]);
    expect(countRunningSessions()).toBe(2);

    // Finishing a command drops it back below the running threshold.
    applyTerminalSemanticEvents('run-a', [{ type: 'commandFinish', exitCode: 0 }]);
    expect(countRunningSessions()).toBe(1);
  });

  it('leaves out the excepted session and nothing else', () => {
    applyTerminalSemanticEvents('run-a', [{ type: 'commandStart', source: 'osc633_boundaries' }]);
    applyTerminalSemanticEvents('run-b', [{ type: 'commandStart', source: 'osc633_boundaries' }]);
    expect(countRunningSessions('run-a')).toBe(1);
    expect(countRunningSessions('idle')).toBe(2);
    expect(countRunningSessions(null)).toBe(2);
  });
});

describe('seedLaunchedCommand (dor split/ensure command launches)', () => {
  afterEach(() => removeTerminalPaneState('launch'));

  it('reports a launched command so ensure can match it, then clears it on finish', () => {
    seedTerminalManualCwd('launch', '/repo/app');
    seedLaunchedCommand('launch', 'pnpm dev:website');

    const live = getTerminalPaneState('launch');
    expect(live.currentCommand?.rawCommandLine).toBe('pnpm dev:website');
    expect(live.currentCommand?.cwdAtStart?.path).toBe('/repo/app');
    expect(surfaceRunsCommand(live, 'pnpm dev:website', '/repo/app')).toBe(true);

    applyTerminalSemanticEvents('launch', [{ type: 'commandFinish', exitCode: 0 }]);

    const done = getTerminalPaneState('launch');
    expect(done.currentCommand).toBeNull();
    expect(surfaceRunsCommand(done, 'pnpm dev:website', '/repo/app')).toBe(false);
  });

  it('still matches once the shell re-reports a launched command the parser rewrites', () => {
    for (const command of ["printf '%s\\n' 'a  b\tc'", "dor builtin-file '/x/3.05\u202fPM.png'", `less '/x/${'a'.repeat(2100)}'`]) {
      seedTerminalManualCwd('launch', '/repo/app');
      seedLaunchedCommand('launch', command);
      const reported = new TerminalProtocolParser().process(`\x1b]633;E;${command}\x07\x1b]633;C\x07`).events
        .flatMap(event => event.kind === 'semantic' ? [event.event] : []);
      applyTerminalSemanticEvents('launch', reported);
      const live = getTerminalPaneState('launch');
      expect(live.currentCommand?.rawCommandLine, command.slice(0, 30)).not.toBe(command);
      expect(surfaceRunsCommand(live, command, '/repo/app'), command.slice(0, 30)).toBe(true);
      removeTerminalPaneState('launch');
    }
  });
});

describe('a local directory reported by OSC 7 with this machine\'s name', () => {
  afterEach(() => {
    removeTerminalPaneState('fish');
    setReplayLocalHost(undefined);
  });

  // fish's own report on every prompt: `file://` and the machine's hostname.
  const FISH = '\x1b]7;file://mac-mini.lan/Users/me/repo\x07';

  it('is inheritable, and so persisted, when the owner parses it', () => {
    const { events } = new TerminalProtocolParser(undefined, 'mac-mini.lan').process(FISH);
    applyTerminalSemanticEvents('fish', collectTerminalSemanticEvents(events));
    expect(getInheritableCwd('fish')).toBe('/Users/me/repo');
  });

  it('is inheritable when a replay parses it, once the host has named itself', () => {
    setReplayLocalHost('mac-mini');
    parseReplay('fish', FISH);
    expect(getInheritableCwd('fish')).toBe('/Users/me/repo');
  });

  it('stays remote from another machine', () => {
    const { events } = new TerminalProtocolParser(undefined, 'build-box').process(FISH);
    applyTerminalSemanticEvents('fish', collectTerminalSemanticEvents(events));
    expect(getInheritableCwd('fish')).toBeUndefined();
  });
});

describe('a replay of a shell that signed its boundaries', () => {
  afterEach(() => removeTerminalPaneState('signed'));

  it('reads only the signed ones, from the start of its window', () => {
    // The window's head can be cut off, so the shell's first signed boundary
    // may be gone: an unsigned run before any signed one counts for nothing.
    parseReplay('signed', '\x1b]633;E;pnpm dev\x07\x1b]633;C\x07', { shellNonce: 'n0nce_of-twenty-two-chars' });
    expect(getTerminalPaneState('signed').currentCommand).toBeNull();
    parseReplay('signed', '\x1b]633;E;pnpm dev;n0nce_of-twenty-two-chars\x07\x1b]633;C;n0nce_of-twenty-two-chars\x07', { shellNonce: 'n0nce_of-twenty-two-chars' });
    expect(getTerminalPaneState('signed').currentCommand?.rawCommandLine).toBe('pnpm dev');
  });
});
