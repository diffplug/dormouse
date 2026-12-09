/**
 * A preview slot switch's terminal ready signal (`docs/specs/dor-tool.md` ->
 * Switching the slot); the rendered switch is pinned by `preview-slot.test.tsx`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setPlatform } from '../../lib/platform';
import { FakePtyAdapter } from '../../lib/platform/fake-adapter';
import { applyTerminalSemanticEvents, removeTerminalPaneState } from '../../lib/terminal-state-store';
import { cwdFromOsc633 } from '../../lib/terminal-state';
import { toolLaunchLine } from '../../lib/tool-launch-line';
import { PREVIEW_OUTPUT_QUIET_MS, toolCommandState, watchTerminalReady } from './use-dor-control';

let fake: FakePtyAdapter;

beforeEach(() => {
  fake = new FakePtyAdapter();
  setPlatform(fake);
  vi.useFakeTimers();
});

afterEach(() => {
  removeTerminalPaneState('slot');
  vi.useRealTimers();
});

describe('watchTerminalReady', () => {
  /** Armed as `line` is written; its run starts unless `started` is false. */
  function watch(terminalFace = true, line = 'less /repo/b.md', started = true) {
    fake.spawnPty('slot');
    applyTerminalSemanticEvents('slot', [{ type: 'commandFinish', exitCode: 130 }]);
    const onReady = vi.fn();
    const stop = watchTerminalReady('slot', line, () => terminalFace, onReady);
    if (started) applyTerminalSemanticEvents('slot', [
      { type: 'commandLine', commandLine: 'less /repo/b.md' }, { type: 'commandStart', source: 'osc633_boundaries' },
    ]);
    return { onReady, stop };
  }

  it('is ready once visible output goes quiet, but not on its echo or OSC alone', () => {
    const { onReady, stop } = watch();
    fake.sendOutput('slot', 'less /repo/b.md\r\n\x1b]2;b.md\x07\x1b[?1049h');
    vi.advanceTimersByTime(PREVIEW_OUTPUT_QUIET_MS);
    expect(onReady).not.toHaveBeenCalled();
    fake.sendOutput('slot', '# b\r\n');
    vi.advanceTimersByTime(PREVIEW_OUTPUT_QUIET_MS - 1);
    fake.sendOutput('slot', 'more\r\n');
    vi.advanceTimersByTime(PREVIEW_OUTPUT_QUIET_MS - 1);
    expect(onReady).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onReady).toHaveBeenCalledOnce();
    stop();
  });

  it('is not ready on a control sequence split across output chunks', () => {
    const { onReady, stop } = watch();
    fake.sendOutput('slot', 'less /repo/b.md\r\n\x1b[?10');
    fake.sendOutput('slot', '49h\x1b[?25l');
    vi.advanceTimersByTime(PREVIEW_OUTPUT_QUIET_MS);
    expect(onReady).not.toHaveBeenCalled();
    stop();
  });

  it('takes the echo of the line it was written as for its command, not output, however its reads split it', () => {
    const written = toolLaunchLine('posix', '0123456789abcdef0123456789abcdef', 'less /repo/b.md');
    const line = `${written}\r\n`;
    for (const at of [line.length, 40, 70]) {
      // The first read can come before the shell reports the run.
      const { onReady, stop } = watch(true, written, false);
      fake.sendOutput('slot', line.slice(0, at));
      applyTerminalSemanticEvents('slot', [{ type: 'commandStart', source: 'osc633_boundaries' }]);
      fake.sendOutput('slot', line.slice(at));
      vi.advanceTimersByTime(PREVIEW_OUTPUT_QUIET_MS);
      expect(onReady, `split at ${at}`).not.toHaveBeenCalled();
      // What follows the echo is output.
      fake.sendOutput('slot', '\r\n# b\r\n');
      vi.advanceTimersByTime(PREVIEW_OUTPUT_QUIET_MS);
      expect(onReady).toHaveBeenCalledOnce();
      stop();
    }
    // Echo off: output the bare command or the line starts with is output.
    for (const output of ['less\r\n', 'export\r\n']) {
      const { onReady, stop } = watch(true, written);
      fake.sendOutput('slot', output);
      vi.advanceTimersByTime(PREVIEW_OUTPUT_QUIET_MS);
      expect(onReady, output).toHaveBeenCalledOnce();
      stop();
    }
  });

  it('waits on a browser face, however quiet the terminal', () => {
    const { onReady, stop } = watch(false);
    fake.sendOutput('slot', 'Serving on :7007\r\n');
    vi.advanceTimersByTime(PREVIEW_OUTPUT_QUIET_MS);
    expect(onReady).not.toHaveBeenCalled();
    stop();
  });

  it('is ready when its command finishes', () => {
    const { onReady, stop } = watch();
    applyTerminalSemanticEvents('slot', [{ type: 'commandFinish', exitCode: 1 }]);
    expect(onReady).toHaveBeenCalledOnce();
    stop();
  });

  it('stops listening once stopped', () => {
    const { onReady, stop } = watch();
    fake.sendOutput('slot', '# b\r\n');
    stop();
    vi.advanceTimersByTime(PREVIEW_OUTPUT_QUIET_MS);
    applyTerminalSemanticEvents('slot', [{ type: 'commandFinish', exitCode: 1 }]);
    expect(onReady).not.toHaveBeenCalled();
  });
});

describe('toolCommandState', () => {
  it('does not mistake shell integration or old history for command startup', () => {
    applyTerminalSemanticEvents('slot', [{ type: 'cwd', cwd: cwdFromOsc633('/repo')! }]);
    expect(toolCommandState('created', 'slot', 'server', '/repo')).toBe('unconfirmed');
    expect(toolCommandState('existing', 'slot', 'server', '/repo')).toBe('queued');
    applyTerminalSemanticEvents('slot', [
      { type: 'commandLine', commandLine: 'server' }, { type: 'commandStart', source: 'osc633_boundaries' },
    ]);
    expect(toolCommandState('created', 'slot', 'server', '/repo')).toBe('running');
    expect(toolCommandState('created', 'slot', 'other', '/repo')).toBe('unconfirmed');
    expect(toolCommandState('takeover', 'slot', 'server', '/repo')).toBe('queued');
    expect(toolCommandState('pending', 'slot', 'server', '/repo')).toBe('awaiting_approval');
    applyTerminalSemanticEvents('slot', [{ type: 'commandFinish', exitCode: 1 }]);
    expect(toolCommandState('created', 'slot', 'server', '/repo')).toBe('ended');
    expect(toolCommandState('retargeted', 'slot', 'server', '/repo')).toBe('queued');
    expect(toolCommandState('superseded', 'slot', 'server', '/repo')).toBe('ended');
  });
});
