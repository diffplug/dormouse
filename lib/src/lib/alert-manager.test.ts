import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertManager, AWAIT_GRACE_MS, DEFAULT_ALERT_STATE, MAX_AWAIT_TIMEOUT_MS, normalizeActivityNotification } from './alert-manager';
import type { ActivityNotification, AlertState, AwaitHandle, AwaitOutcome } from './alert-manager';
import { applyTerminalEvents, TerminalProtocolParser } from './terminal-protocol';
import { cfg } from '../cfg';
import { toPersistedAlertState } from './session-types';
import {
  armCommandExit,
  collectEpisodes,
  engage,
  fallQuiet,
  finishCommand,
  goIdle,
  leave,
  paint,
  press,
  programRecord,
  report,
  REPORT,
  runCommand,
} from './alert-manager-test-utils';

/** Long enough that no test below reaches it by accident. */
const NEVER = 600_000;

const DONE: ActivityNotification = { source: 'OSC 7501', title: null, body: null, status: { state: 'done', kind: null } };
const permission = (msg: string | null): ActivityNotification => ({ source: 'OSC 7501', title: null, body: msg, status: { state: 'blocked', kind: 'permission' } });

/**
 * Watch a parked await without blocking on it: the reader flushes microtasks
 * and answers `null` while the await is still waiting.
 */
function watch(handle: AwaitHandle): () => Promise<AwaitOutcome | null> {
  let seen: AwaitOutcome | null = null;
  void handle.promise.then((outcome) => {
    seen = outcome;
  });
  return async () => {
    await Promise.resolve();
    await Promise.resolve();
    return seen;
  };
}

describe('AlertManager in isolation', () => {
  let manager: AlertManager;

  beforeEach(() => {
    vi.useFakeTimers();
    manager = new AlertManager();
  });

  afterEach(() => {
    manager.dispose();
    vi.useRealTimers();
  });

  /** Every state `id` publishes from now on. */
  function published(id: string): AlertState[] {
    const states: AlertState[] = [];
    manager.onStateChange((changed, state) => { if (changed === id) states.push(state); });
    return states;
  }

  describe('aux terminal Sessions', () => {
    const AUX = 'aux';

    it('alerts no one, publishes nothing, and accepts no report or control until promoted', () => {
      const states: string[] = [];
      manager.onStateChange((id) => states.push(id));
      manager.setAux(AUX, true);
      runCommand(manager, AUX, 'claude');
      report(manager, AUX, 'working');
      report(manager, AUX, 'done');
      applyTerminalEvents(manager, AUX, [{ kind: 'notification', notification: { source: 'OSC 9', title: null, body: 'done' } }]);
      applyTerminalEvents(manager, AUX, [{ kind: 'progress', progress: { state: 'normal', percent: 40 } }]);
      engage(manager, AUX);
      manager.acknowledge(AUX, { input: true });
      leave(manager);
      manager.toggleTodo(AUX);
      manager.clearTodo(AUX);
      manager.seed(AUX, { todo: true });
      press(manager, AUX);
      finishCommand(manager, AUX, 1);
      manager.onExit(AUX, 0);
      vi.advanceTimersByTime(10_000);

      expect(states).toEqual([]);
      expect(manager.getState(AUX)).toEqual(DEFAULT_ALERT_STATE);
      expect(manager.getAllStates().has(AUX)).toBe(false);
      // Removing an aux terminal that never published tells subscribers nothing either.
      manager.remove(AUX);
      expect(states).toEqual([]);
    });

    it('cancels an await on an aux terminal', async () => {
      manager.setAux(AUX, true);
      await expect(manager.awaitCompletion(AUX, { until: 'rest', timeoutMs: 10_000 }).promise)
        .resolves.toEqual({ kind: 'cancelled', waitedMs: 0 });
    });

    it('keeps its records, so promotion publishes them, but never dispatches what they said', () => {
      manager.setAux(AUX, true);
      runCommand(manager, AUX, 'claude');
      report(manager, AUX, 'blocked', { kind: 'permission', msg: 'approve Bash: ls' });
      report(manager, AUX, 'working', { id: 'shell' });

      manager.setAux(AUX, false);
      expect(manager.getState(AUX)).toMatchObject({
        status: 'IDLE',
        phase: 'blocked',
        records: [programRecord('blocked', { kind: 'permission', msg: 'approve Bash: ls' }), programRecord('working', { id: 'shell' })],
        todo: false,
        notification: null,
        episode: null,
      });
      vi.advanceTimersByTime(10_000);
      expect(manager.getState(AUX).status).toBe('IDLE');
    });

    it('keeps the tracker running for an agent, so promotion mid-turn shows it working', () => {
      manager.setAux(AUX, true);
      runCommand(manager, AUX, 'claude');
      paint(manager, AUX);
      manager.setAux(AUX, false);
      expect(manager.getState(AUX).phase).toBe('working');
    });

    it('never counts the echo of input into an aux terminal as work', () => {
      manager.setAux(AUX, true);
      runCommand(manager, AUX, 'claude');
      // Typing a draft at ~7 keys a second, each key echoed.
      for (let t = 0; t < 3_000; t += 140) {
        manager.acknowledge(AUX, { input: true });
        vi.advanceTimersByTime(8);
        manager.onData(AUX);
        vi.advanceTimersByTime(132);
      }
      manager.setAux(AUX, false);
      expect(manager.getState(AUX).phase).toBeNull();
    });

    it('does not ring the exit of a command it never saw engaged', () => {
      manager.setAux(AUX, true);
      runCommand(manager, AUX, 'npm run build');
      manager.setAux(AUX, false);
      vi.advanceTimersByTime(30_000);
      finishCommand(manager, AUX);
      expect(manager.getState(AUX).status).toBe('IDLE');

      // The ordinary seen rule applies from promotion on.
      runCommand(manager, AUX, 'npm run build');
      engage(manager, AUX);
      leave(manager);
      vi.advanceTimersByTime(30_000);
      finishCommand(manager, AUX);
      expect(manager.getState(AUX).status).toBe('ALERT_RINGING');
    });

    it('never rings a completion held before it became an aux terminal: the hold coming due drops it, as a fresh one is', () => {
      manager.applyTerminalSemanticEvents(AUX, [{ type: 'promptStart' }]);
      engage(manager, AUX);
      manager.notifyFromProtocol(AUX, REPORT);
      leave(manager);
      // A failed placement hands the Session back to its parent as an aux terminal.
      manager.setAux(AUX, true);
      vi.advanceTimersByTime(cfg.alert.leaveGrace);

      manager.setAux(AUX, false);
      expect(manager.getState(AUX)).toMatchObject({ status: 'IDLE', episode: null, todo: true, notification: REPORT });
      // Nothing is left held to ring later either.
      engage(manager, AUX);
      goIdle(manager, AUX);
      expect(manager.getState(AUX).status).toBe('IDLE');
    });
  });

  // --- One ring latch (`docs/specs/alert.md` -> Clearing And TODO) ---

  /** Raise a ring from `source` on a fresh Session, unattended. */
  function ringFrom(id: string, source: 'status' | 'report' | 'exit'): void {
    if (source === 'status') {
      report(manager, id, 'working');
      report(manager, id, 'done');
    } else if (source === 'report') {
      manager.notifyFromProtocol(id, REPORT);
    } else {
      armCommandExit(manager, id);
      finishCommand(manager, id);
    }
    expect(manager.getState(id).status).toBe('ALERT_RINGING');
  }

  /** The detail `ringFrom` raises from each source. */
  const RING_DETAIL = {
    status: DONE,
    report: REPORT,
    exit: { source: 'COMMAND_EXIT', title: 'Command finished', body: 'pnpm build exited 0' },
  } as const;

  it.each(['status', 'report', 'exit'] as const)('a %s ring shows its own detail and never sets TODO', (source) => {
    const id = `ring-no-todo-${source}`;
    ringFrom(id, source);
    expect(manager.getState(id)).toMatchObject({ todo: false, notification: RING_DETAIL[source] });

    // A TODO already standing stays as it was, the ring showing its own detail.
    const flagged = `ring-over-todo-${source}`;
    manager.toggleTodo(flagged);
    ringFrom(flagged, source);
    expect(manager.getState(flagged)).toMatchObject({ todo: true, notification: RING_DETAIL[source] });
  });

  /** The verbs that turn a ring into a TODO: a look without typing. */
  const lookVerbs = {
    acknowledge: (id: string) => manager.acknowledge(id, { input: false }),
    dismissAlert: (id: string) => manager.dismissAlert(id),
    toggleTodo: (id: string) => manager.toggleTodo(id),
  };

  it.each(['status', 'report', 'exit'] as const)('acknowledging without input, dismissing, or toggling TODO on a %s ring leaves a TODO with its detail', (source) => {
    for (const verb of ['acknowledge', 'dismissAlert', 'toggleTodo'] as const) {
      const id = `ring-leaves-todo-${source}-${verb}`;
      ringFrom(id, source);
      lookVerbs[verb](id);
      expect(manager.getState(id)).toMatchObject({ episode: null, todo: true, notification: RING_DETAIL[source] });
      expect(manager.getState(id).status).not.toBe('ALERT_RINGING');
    }
  });

  it.each(['status', 'report', 'exit'] as const)('typing or clearing TODO on a %s ring leaves no TODO and no detail', (source) => {
    const verbs = {
      acknowledgeInput: (id: string) => manager.acknowledge(id, { input: true }),
      clearTodo: (id: string) => manager.clearTodo(id),
    };
    for (const verb of ['acknowledgeInput', 'clearTodo'] as const) {
      const id = `todo-off-ringing-${source}-${verb}`;
      manager.toggleTodo(id);
      ringFrom(id, source);
      verbs[verb](id);
      expect(manager.getState(id)).toMatchObject({ episode: null, todo: false, notification: null });
      expect(manager.getState(id).status).not.toBe('ALERT_RINGING');
    }
  });

  it('toggles a TODO that was already standing off when its ring is toggled', () => {
    const id = 'toggle-ring-over-todo';
    manager.toggleTodo(id);
    ringFrom(id, 'report');
    manager.toggleTodo(id);
    expect(manager.getState(id)).toMatchObject({ episode: null, todo: false, notification: null });
  });

  it.each([
    ['status', DONE],
    ['report', REPORT],
  ] as const)('persists an unacknowledged %s ring as a TODO, and restores it', (source, notification) => {
    const id = `restart-${source}`;
    ringFrom(id, source);
    const persisted = JSON.parse(JSON.stringify(toPersistedAlertState(manager.getState(id))));
    expect(persisted).toEqual({ status: 'ALERT_RINGING', todo: true, notification });

    const restarted = new AlertManager();
    try {
      restarted.seed(id, persisted);
      // The TODO comes back; the record it described does not.
      expect(restarted.getState(id)).toMatchObject({ status: 'IDLE', episode: null, todo: true, notification, phase: null, records: [] });
    } finally {
      restarted.dispose();
    }
  });

  it('restores a persisted OSC 7501 TODO with its status, and reads one it cannot validate as none', () => {
    const blockedTodo = { source: 'OSC 7501', title: null, body: 'approve Bash: rm', status: { state: 'blocked', kind: 'permission' } };
    manager.seed('restored', { todo: true, notification: blockedTodo });
    expect(manager.getState('restored')).toMatchObject({ todo: true, notification: blockedTodo });

    for (const notification of [
      { source: 'OSC 7501', title: null, body: 'x' },
      { source: 'OSC 7501', title: null, body: null, status: { state: 'working', kind: null } },
      { source: 'OSC 7501', title: null, body: null, status: { state: 'done', kind: 'permission' } },
      { source: 'OSC 9;4', title: 'cargo build finished', body: 'Progress 100%' },
      { source: 'WATCHING', title: 'claude went quiet', body: null },
    ]) {
      expect(normalizeActivityNotification(notification), JSON.stringify(notification)).toBeNull();
      manager.seed('unreadable', { todo: true, notification });
      expect(manager.getState('unreadable')).toMatchObject({ todo: true, notification: null });
    }
  });

  describe('detail joining a ring', () => {
    const text: ActivityNotification = { source: 'OSC 9', title: null, body: 'Build finished: 3 warnings' };
    const otherText: ActivityNotification = { source: 'OSC 777', title: 'Second', body: null };
    const bell: ActivityNotification = { source: 'BEL', title: 'Terminal bell', body: null };
    const exit: ActivityNotification = { source: 'COMMAND_EXIT', title: 'Command finished', body: 'make exited 2' };

    it.each([
      ['a bell never replaces text', text, bell, text],
      ['an exit code replaces a bell', bell, exit, exit],
      ['an exit code never replaces text', text, exit, text],
      ['equally rich text replaces the older', text, otherText, otherText],
    ] as const)('%s', (_label, first, joining, shown) => {
      const id = `detail-rank-${_label}`;
      armCommandExit(manager, id, 'make');
      for (const detail of [first, joining]) {
        if (detail.source === 'COMMAND_EXIT') finishCommand(manager, id, 2);
        else manager.notifyFromProtocol(id, detail);
      }
      expect(manager.getState(id)).toMatchObject({ status: 'ALERT_RINGING', notification: shown });
    });

    it('shows the most urgent attention record over any other source, and the others once it is gone', () => {
      const id = 'detail-status-first';
      armCommandExit(manager, id, 'make');
      finishCommand(manager, id, 2);
      report(manager, id, 'done');
      expect(manager.getState(id).notification).toEqual(DONE);
      report(manager, id, 'error', { id: 'sub' });
      expect(manager.getState(id).notification).toMatchObject({ status: { state: 'error' } });
      // The records stop asking: `status` is withdrawn, the exit stays.
      report(manager, id, 'idle');
      report(manager, id, 'idle', { id: 'sub' });
      expect(manager.getState(id)).toMatchObject({ status: 'ALERT_RINGING', notification: exit });
    });
  });

  it('rings a report again after the user acknowledged one', () => {
    const id = 'acknowledged-then-report';
    manager.notifyFromProtocol(id, { source: 'OSC 9', title: null, body: 'first' });
    manager.dismissAlert(id);
    manager.notifyFromProtocol(id, { source: 'OSC 9', title: null, body: 'second' });
    expect(manager.getState(id)).toMatchObject({ status: 'ALERT_RINGING', notification: { body: 'second' } });
  });

  // A prompt boundary with no finish event (an OSC 133 emitter that skips D)
  // still ends the command: alert.md -> "Command-exit Track".
  it('rings at a prompt boundary that arrives without a finish event', () => {
    const id = 'command-exit-prompt';
    armCommandExit(manager, id);
    manager.applyTerminalSemanticEvents(id, [{ type: 'promptStart' }]);
    expect(manager.getState(id)).toMatchObject({
      status: 'ALERT_RINGING',
      notification: { source: 'COMMAND_EXIT', title: 'Command finished', body: 'pnpm build' },
    });
  });

  // `docs/specs/alert.md` -> Public State.
  it('a second source joining mid-episode keeps the episode id', () => {
    const id = 'episode-cross-track';
    const episodes = collectEpisodes(manager, id);
    armCommandExit(manager, id);
    applyTerminalEvents(manager, id, [
      { kind: 'notification', notification: { source: 'BEL', title: 'Terminal bell', body: null } },
    ]);
    const rung = manager.getState(id);
    expect(rung.status).toBe('ALERT_RINGING');

    // The exit joins the ring the bell opened: one enriched summons.
    finishCommand(manager, id);
    expect(manager.getState(id).episode?.id).toBe(rung.episode?.id);
    expect(episodes).toEqual(new Set([rung.episode!.id]));
  });

  it('re-latching after the ring clears starts a new episode', () => {
    const id = 'episode-restart';
    const bell = { source: 'BEL', title: 'Terminal bell', body: null } as const;
    applyTerminalEvents(manager, id, [{ kind: 'notification', notification: bell }]);
    const first = manager.getState(id).episode;
    // Bell spam on an active ring enriches the standing summons.
    applyTerminalEvents(manager, id, [{ kind: 'notification', notification: bell }]);
    expect(manager.getState(id).episode?.id).toBe(first!.id);

    manager.clearTodo(id);
    expect(manager.getState(id).episode).toBeNull();
    applyTerminalEvents(manager, id, [{ kind: 'notification', notification: bell }]);
    expect(manager.getState(id).episode?.id).not.toBe(first!.id);
  });

  // `docs/specs/dor-tool.md` -> Reaping: the host stops the run itself.
  it('rings nothing for a run a reap silenced, keeping the TODO owed', () => {
    const id = 'command-exit-reaped';
    armCommandExit(manager, id);
    manager.toggleTodo(id);
    manager.silenceRun(id);
    expect(manager.getState(id).status).not.toBe('COMMAND_EXIT_ARMED');

    finishCommand(manager, id);
    manager.onExit(id, 130);
    expect(manager.getState(id)).toMatchObject({ status: 'IDLE', todo: true });
  });

  it('clears a command-exit watch on an engaged PTY exit, leaving the held exit as TODO', () => {
    const id = 'command-exit-pty-exit-unarmed';
    engage(manager, id);
    runCommand(manager, id, 'exec true');
    manager.onExit(id, 0);
    engage(manager, 'another-pane');
    expect(manager.getState(id)).toMatchObject({ status: 'IDLE', todo: true, notification: { source: 'COMMAND_EXIT' } });
  });

  it('rings a short seen command that finishes after the user moved to another pane', () => {
    const id = 'short-exit-away';
    engage(manager, id);
    runCommand(manager, id, 'sleep 10');
    engage(manager, 'another-pane');
    vi.advanceTimersByTime(10_000);
    finishCommand(manager, id);
    expect(manager.getState(id)).toMatchObject({ status: 'ALERT_RINGING', notification: { source: 'COMMAND_EXIT' } });
  });

  // --- Ordered ingestion ---

  it('shows a notification after an unarmed command finish despite the final redraw', () => {
    const id = 'ordered-ingestion';
    const parser = new TerminalProtocolParser();
    const feed = (chunk: string): void => {
      const parsed = parser.process(chunk);
      applyTerminalEvents(manager, id, parsed.events);
      if (parsed.visibleData.length > 0) manager.onData(id);
    };
    feed('\x1b]633;E;./build.sh\x07\x1b]633;C\x07');
    for (let t = 0; t < 3_000; t += 200) {
      feed('compiling...\r\n');
      vi.advanceTimersByTime(200);
    }
    // A precmd hook reports after the shell's D and A, in the same read.
    feed('done\r\n\x1b]633;D;0\x07\x1b]633;A\x07\x1b]777;notify;Command completed;./build.sh\x1b\\$ ');

    expect(manager.getState(id)).toMatchObject({
      status: 'ALERT_RINGING',
      notification: { source: 'OSC 777', title: 'Command completed', body: './build.sh' },
    });
  });

  it('applies reports, resets, and boundaries from one read in stream order', () => {
    const id = 'ordered-7501';
    const parser = new TerminalProtocolParser();
    const feed = (chunk: string) => applyTerminalEvents(manager, id, parser.process(chunk).events);
    feed('\x1b]633;E;claude\x07\x1b]633;C\x07\x1b]7501;state=working\x1b\\\x1b]7501;state=done\x1b\\');
    expect(manager.getState(id)).toMatchObject({ status: 'ALERT_RINGING', records: [programRecord('done')] });
    // A report after RIS in the same read stands; one before it is gone.
    feed('\x1b]7501;id=a:state=working\x1b\\\x1bc\x1b]7501;id=b:state=working\x1b\\');
    expect(manager.getState(id).records).toEqual([programRecord('working', { id: 'b' })]);
  });

  it('judges phase and publishes once per parse batch', async () => {
    const id = 'batched-7501';
    const parser = new TerminalProtocolParser();
    const feed = (chunk: string) => applyTerminalEvents(manager, id, parser.process(chunk).events);
    feed('\x1b]7501;state=working\x1b\\');
    const handle = manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER });
    const outcome = watch(handle);
    const states = published(id);
    feed('\x1b]7501;state=clear\x1b\\\x1b]7501;state=working:progress=10\x1b\\\x1b]7501;id=a:state=working\x1b\\');
    expect(await outcome()).toBeNull();
    expect(states).toHaveLength(1);
    expect(states[0]).toMatchObject({ phase: 'working', progress: 10, records: [programRecord('working', { progress: 10 }), programRecord('working', { id: 'a' })] });
  });

  it('takes stopped from reported work cleared and restarted idle in one parse batch', async () => {
    const id = 'batched-7501-stopped';
    const parser = new TerminalProtocolParser();
    const feed = (chunk: string) => applyTerminalEvents(manager, id, parser.process(chunk).events);
    feed('\x1b]7501;state=working\x1b\\');
    const outcome = watch(manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER }));
    feed('\x1b]7501;state=clear\x1b\\\x1b]7501;state=idle\x1b\\');
    expect(await outcome()).toEqual({ kind: 'resolved', cause: 'idle', waitedMs: 0 });
  });

  it('ends the episode when attention lapses mid-batch, so attention regained opens a new one', () => {
    const id = 'batched-7501-episode';
    const parser = new TerminalProtocolParser();
    const feed = (chunk: string) => applyTerminalEvents(manager, id, parser.process(chunk).events);
    const episodes = collectEpisodes(manager, id);
    feed('\x1b]7501;state=blocked\x1b\\');
    const first = manager.getState(id).episode?.id;
    feed('\x1b]7501;state=working\x1b\\\x1b]7501;state=done\x1b\\');
    expect(manager.getState(id)).toMatchObject({ status: 'ALERT_RINGING', phase: null });
    expect(manager.getState(id).episode?.id).not.toBe(first);
    expect(episodes.size).toBe(2);
  });

  it('leaves no ring when attention lapses and returns mid-batch while engaged', () => {
    const id = 'batched-7501-engaged';
    const parser = new TerminalProtocolParser();
    const feed = (chunk: string) => applyTerminalEvents(manager, id, parser.process(chunk).events);
    feed('\x1b]7501;state=clear\x1b\\\x1b]7501;state=blocked\x1b\\');
    expect(manager.getState(id).status).toBe('ALERT_RINGING');
    engage(manager, id);
    feed('\x1b]7501;state=clear\x1b\\\x1b]7501;state=blocked\x1b\\');
    expect(manager.getState(id)).toMatchObject({ status: 'IDLE', episode: null, todo: false, phase: 'blocked' });
  });

  // --- Program status (`docs/specs/alert.md` -> Program status) ---

  describe('program status', () => {
    it('publishes records, phase, and progress as they change, and nothing for an identical report', () => {
      const id = 'records';
      const states = published(id);
      report(manager, id, 'working', { app: 'claude' });
      expect(manager.getState(id)).toMatchObject({ phase: 'working', progress: null, records: [programRecord('working', { app: 'claude' })] });
      report(manager, id, 'working', { app: 'claude', progress: 40 });
      expect(manager.getState(id)).toMatchObject({ phase: 'working', progress: 40 });
      const count = states.length;
      const records = manager.getState(id).records;
      // Codex re-sends identical `working` reports in bursts.
      for (let i = 0; i < 5; i++) report(manager, id, 'working', { app: 'claude', progress: 40 });
      expect(states).toHaveLength(count);
      expect(manager.getState(id).records).toBe(records);
    });

    it('re-sent identical done changes nothing, and a new msg dispatches again', () => {
      const id = 'done-repeat';
      const episodes = collectEpisodes(manager, id);
      report(manager, id, 'done');
      manager.acknowledge(id, { input: false });
      report(manager, id, 'done');
      expect(manager.getState(id)).toMatchObject({ status: 'IDLE', todo: true });
      report(manager, id, 'done', { msg: 'second turn' });
      expect(manager.getState(id)).toMatchObject({ status: 'ALERT_RINGING', notification: { body: 'second turn' } });
      expect(episodes.size).toBe(2);
    });

    it('a Claude-like turn while away rings blocked, withdraws it on approval, and rings done', () => {
      const id = 'claude-away';
      runCommand(manager, id, 'claude');
      report(manager, id, 'idle', { app: 'claude' });
      expect(manager.getState(id)).toMatchObject({ phase: null, status: 'IDLE' });
      report(manager, id, 'working', { app: 'claude' });
      expect(manager.getState(id).phase).toBe('working');
      report(manager, id, 'blocked', { app: 'claude', kind: 'permission', msg: 'approve Bash: touch hello.txt' });
      expect(manager.getState(id)).toMatchObject({ phase: 'blocked', status: 'ALERT_RINGING', todo: false, notification: permission('approve Bash: touch hello.txt') });

      // Approved from elsewhere: the record moves on, so its ring goes, leaving no TODO.
      report(manager, id, 'working', { app: 'claude' });
      expect(manager.getState(id)).toMatchObject({ phase: 'working', status: 'IDLE', episode: null, todo: false, notification: null });

      report(manager, id, 'done', { app: 'claude' });
      expect(manager.getState(id)).toMatchObject({ phase: null, status: 'ALERT_RINGING', notification: DONE, todo: false });
    });

    it('a Claude-like turn while engaged holds blocked without a TODO, and done with one', () => {
      const id = 'claude-engaged';
      engage(manager, id);
      runCommand(manager, id, 'claude');
      report(manager, id, 'idle');
      report(manager, id, 'working');
      report(manager, id, 'blocked', { kind: 'question', msg: 'answer: red or blue?' });
      expect(manager.getState(id)).toMatchObject({ phase: 'blocked', status: 'IDLE', todo: false, notification: null });
      expect(manager['entries'].get(id)?.held).not.toBeNull();

      report(manager, id, 'working');
      // The hold went with the record it showed.
      expect(manager['entries'].get(id)?.held).toBeNull();
      report(manager, id, 'done');
      expect(manager.getState(id)).toMatchObject({ status: 'IDLE', todo: true, notification: DONE });
    });

    it('a blocked hold that comes due rings, and a look at that ring leaves no TODO', () => {
      const id = 'blocked-hold-due';
      engage(manager, id);
      report(manager, id, 'blocked', { kind: 'permission', msg: 'approve' });
      goIdle(manager, id);
      expect(manager.getState(id)).toMatchObject({ status: 'ALERT_RINGING', todo: false, notification: permission('approve') });

      manager.acknowledge(id, { input: false });
      expect(manager.getState(id)).toMatchObject({ status: 'IDLE', todo: false, notification: null, phase: 'blocked' });
    });

    it('block trumps TODO: a look or dismiss on a blocked ring leaves none, and one standing stays', () => {
      for (const verb of ['acknowledge', 'dismissAlert'] as const) {
        const id = `blocked-look-${verb}`;
        report(manager, id, 'blocked', { kind: 'auth' });
        const saved = toPersistedAlertState(manager.getState(id));
        expect(saved).toEqual({ status: 'ALERT_RINGING', todo: false, notification: null });
        // A host saving again with no live state projects the snapshot itself.
        expect(toPersistedAlertState(saved)).toEqual(saved);
        lookVerbs[verb](id);
        expect(manager.getState(id)).toMatchObject({ status: 'IDLE', todo: false, notification: null, phase: 'blocked' });
      }
      const flagged = 'blocked-over-todo';
      manager.notifyFromProtocol(flagged, REPORT);
      manager.dismissAlert(flagged);
      report(manager, flagged, 'blocked', { kind: 'auth' });
      // The ring over the TODO leaves it its own detail, published and persisted.
      expect(manager.getState(flagged)).toMatchObject({ status: 'ALERT_RINGING', todo: true, notification: REPORT });
      expect(toPersistedAlertState(manager.getState(flagged))).toEqual({ status: 'ALERT_RINGING', todo: true, notification: REPORT });
      manager.dismissAlert(flagged);
      expect(manager.getState(flagged)).toMatchObject({ todo: true, notification: REPORT });
    });

    it('block trumps TODO in a hold too, leaving the TODO a done hold set', () => {
      const id = 'blocked-hold-over-done';
      engage(manager, id);
      report(manager, id, 'done', { id: 'a' });
      expect(manager.getState(id)).toMatchObject({ todo: true, notification: DONE });
      report(manager, id, 'blocked', { id: 'b', kind: 'permission' });
      expect(manager.getState(id)).toMatchObject({ status: 'IDLE', todo: true, notification: DONE, phase: 'blocked' });
    });

    it('a ring opened by the status of a record that is cleared goes away', () => {
      const id = 'cleared';
      report(manager, id, 'error', { id: 'task' });
      expect(manager.getState(id).status).toBe('ALERT_RINGING');
      manager.applyProgramReport(id, { op: 'clear', id: 'task' });
      expect(manager.getState(id)).toMatchObject({ status: 'IDLE', records: [], todo: false });
    });

    it('rings a status inside the echo window', () => {
      const id = 'status-echo';
      report(manager, id, 'working');
      press(manager, id);
      report(manager, id, 'blocked', { kind: 'permission' });
      expect(manager.getState(id).status).toBe('ALERT_RINGING');
    });

    describe('while reporting', () => {
      it('ignores BEL, OSC 9, OSC 99, OSC 777 and 9;4, and honours them again after a command boundary', () => {
        const id = 'legacy-silenced';
        runCommand(manager, id, 'claude');
        report(manager, id, 'done');
        manager.dismissAlert(id);
        const before = manager.getState(id);
        manager.notifyFromProtocol(id, REPORT);
        manager.notifyFromProtocol(id, { source: 'BEL', title: 'Terminal bell', body: null });
        manager.notifyFromProtocol(id, { source: 'OSC 99', title: 'Claude Code', body: 'Claude is waiting for your input' });
        manager.updateProtocolProgress(id, { state: 'indeterminate', percent: null });
        expect(manager.getState(id)).toEqual(before);

        finishCommand(manager, id);
        // `done` survives the finish, but reporting does not.
        expect(manager.getState(id).records).toEqual([programRecord('done')]);
        manager.notifyFromProtocol(id, REPORT);
        expect(manager.getState(id)).toMatchObject({ status: 'ALERT_RINGING', notification: REPORT });
        manager.updateProtocolProgress(id, { state: 'normal', percent: 30 });
        expect(manager.getState(id)).toMatchObject({ phase: 'working', progress: 30 });
      });

      it('gives no await a claim on a legacy notification', async () => {
        const id = 'legacy-no-claim';
        report(manager, id, 'working');
        const outcome = watch(manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER }));
        manager.notifyFromProtocol(id, REPORT);
        expect(await outcome()).toBeNull();
        report(manager, id, 'done');
        expect(await outcome()).toMatchObject({ kind: 'resolved', cause: 'done' });
      });

      it.each([
        ['a report that leaves no record', (manager: AlertManager, id: string) => manager.applyProgramReport(id, { op: 'clearAll' })],
        ['RIS', (manager: AlertManager, id: string) => manager.terminalReset(id)],
      ] as const)('ends at %s', (_label, end) => {
        const id = `latch-off-${_label}`;
        report(manager, id, 'working');
        end(manager, id);
        manager.notifyFromProtocol(id, REPORT);
        expect(manager.getState(id).status).toBe('ALERT_RINGING');
      });
    });

    describe('boundaries and RIS', () => {
      function standing(id: string): void {
        report(manager, id, 'working', { id: 'w' });
        report(manager, id, 'blocked', { id: 'b' });
        report(manager, id, 'idle', { id: 'i' });
        report(manager, id, 'done', { id: 'd' });
        report(manager, id, 'error', { id: 'e' });
      }

      it.each([
        ['a command finish', (manager: AlertManager, id: string) => finishCommand(manager, id)],
        ['a prompt', (manager: AlertManager, id: string) => manager.applyTerminalSemanticEvents(id, [{ type: 'promptStart' }])],
        ['PTY exit', (manager: AlertManager, id: string) => manager.onExit(id, 0)],
      ] as const)('%s drops working, blocked, and idle records, keeping done and error', (_label, cross) => {
        const id = `finish-drops-${_label}`;
        standing(id);
        cross(manager, id);
        expect(manager.getState(id).records.map((record) => record.id)).toEqual(['d', 'e']);
        expect(manager.getState(id).phase).toBeNull();
      });

      it.each([
        ['a command start', (manager: AlertManager, id: string) => runCommand(manager, id, 'ls')],
        ['RIS', (manager: AlertManager, id: string) => manager.terminalReset(id)],
      ] as const)('%s drops every record, and the status ring with them', (_label, cross) => {
        const id = `drops-all-${_label}`;
        standing(id);
        expect(manager.getState(id).status).toBe('ALERT_RINGING');
        cross(manager, id);
        expect(manager.getState(id)).toMatchObject({ records: [], phase: null, status: 'IDLE', todo: false });
      });

      it('lets a killed program\'s working record stand without a boundary', () => {
        const id = 'killed';
        report(manager, id, 'working');
        vi.advanceTimersByTime(60 * 60_000);
        expect(manager.getState(id).phase).toBe('working');
      });
    });

    it('holds at most 64 records, evicting the least recently reported', () => {
      const id = 'cap';
      for (let i = 0; i < 65; i++) report(manager, id, 'working', { id: `r${i}` });
      const ids = manager.getState(id).records.map((record) => record.id);
      expect(ids).toHaveLength(64);
      expect(ids).not.toContain('r0');
    });
  });

  // --- OSC 9;4 and the output tracker: working sources only ---

  describe('working sources', () => {
    it('a progress cycle shows working with its percentage and raises nothing when it ends', () => {
      const id = 'progress';
      const states = published(id);
      manager.updateProtocolProgress(id, { state: 'normal', percent: 25 });
      expect(manager.getState(id)).toMatchObject({ phase: 'working', progress: 25, status: 'IDLE' });
      for (const end of [{ state: 'normal', percent: 100 }, { state: 'clear', percent: null }, { state: 'error', percent: null }] as const) {
        manager.updateProtocolProgress(id, { state: 'indeterminate', percent: null });
        manager.updateProtocolProgress(id, end);
        vi.advanceTimersByTime(10_000);
        expect(manager.getState(id)).toMatchObject({ phase: null, progress: null, status: 'IDLE', todo: false, notification: null });
      }
      expect(states.every((state) => state.status !== 'ALERT_RINGING')).toBe(true);
    });

    it.each([
      ['commandStart', (manager: AlertManager, id: string) => runCommand(manager, id, 'other-tool')],
      ['commandFinish', (manager: AlertManager, id: string) => finishCommand(manager, id, 130)],
      ['promptStart', (manager: AlertManager, id: string) => manager.applyTerminalSemanticEvents(id, [{ type: 'promptStart' }])],
      ['PTY exit', (manager: AlertManager, id: string) => manager.onExit(id, 137)],
      ['a host interrupt', (manager: AlertManager, id: string) => manager.silenceRun(id)],
    ] as const)('%s ends a progress cycle the program abandoned', (_label, cross) => {
      const id = `abandoned-progress-${_label}`;
      runCommand(manager, id, 'cargo build');
      manager.updateProtocolProgress(id, { state: 'normal', percent: 40 });
      cross(manager, id);
      expect(manager.getState(id)).toMatchObject({ phase: null, episode: null, todo: false });
    });

    it('reporting starting ends a progress cycle, which stays ended once reporting does', () => {
      const id = 'progress-reporting';
      manager.updateProtocolProgress(id, { state: 'normal', percent: 40 });
      report(manager, id, 'idle');
      manager.applyProgramReport(id, { op: 'clearAll' });
      expect(manager.getState(id)).toMatchObject({ phase: null, progress: null });
    });

    it('a progress update never takes a ring away, and a ring never ends the cycle', () => {
      const id = 'progress-keeps-ring';
      manager.notifyFromProtocol(id, REPORT);
      const ringing = manager.getState(id);
      manager.updateProtocolProgress(id, { state: 'indeterminate', percent: null });
      expect(manager.getState(id)).toMatchObject({ status: 'ALERT_RINGING', episode: ringing.episode });
      manager.acknowledge(id, { input: false });
      expect(manager.getState(id).phase).toBe('working');
    });

    it('the tracker spins for a coding agent after sustained output, and stops in silence', () => {
      const id = 'tracker-agent';
      runCommand(manager, id, 'claude --resume');
      manager.onData(id);
      expect(manager.getState(id).phase).toBeNull();
      paint(manager, id);
      expect(manager.getState(id)).toMatchObject({ phase: 'working', progress: null, status: 'IDLE' });
      fallQuiet();
      expect(manager.getState(id)).toMatchObject({ phase: null, status: 'IDLE', todo: false, notification: null });
    });

    it('the tracker never runs for a command that is not a coding agent, nor without a command', () => {
      runCommand(manager, 'tracker-build', 'pnpm build');
      paint(manager, 'tracker-build');
      expect(manager.getState('tracker-build').phase).toBeNull();
      manager.applyTerminalSemanticEvents('tracker-prompt', [{ type: 'promptStart' }]);
      paint(manager, 'tracker-prompt');
      expect(manager.getState('tracker-prompt').phase).toBeNull();
    });

    it('reporting turns the tracker off, and a boundary resets it', () => {
      const id = 'tracker-reporting';
      runCommand(manager, id, 'claude');
      paint(manager, id);
      expect(manager.getState(id).phase).toBe('working');
      report(manager, id, 'idle');
      expect(manager.getState(id).phase).toBeNull();
      paint(manager, id);
      expect(manager.getState(id).phase).toBeNull();

      finishCommand(manager, id);
      runCommand(manager, id, 'codex');
      paint(manager, id);
      expect(manager.getState(id).phase).toBe('working');
      runCommand(manager, id, 'codex');
      expect(manager.getState(id).phase).toBeNull();
    });

    it('ignores output inside the echo window', () => {
      const id = 'tracker-echo';
      runCommand(manager, id, 'claude');
      for (let t = 0; t < 2_000; t += 100) {
        press(manager, id);
        manager.onData(id);
        vi.advanceTimersByTime(100);
      }
      expect(manager.getState(id).phase).toBeNull();
    });
  });

  // --- Completion events (`docs/specs/alert.md` -> Completion events) ---

  describe('completion events', () => {
    it('rings a status an await declines exactly as if none were parked', async () => {
      const id = 'decline-status';
      runCommand(manager, id, 'claude');
      const outcome = watch(manager.awaitCompletion(id, { until: 'exit', timeoutMs: NEVER }));
      report(manager, id, 'done');
      expect(await outcome()).toBeNull();
      expect(manager.getState(id).status).toBe('ALERT_RINGING');
    });

    it('holds an engaged command finish', () => {
      const id = 'observe-engaged-command';
      engage(manager, id);
      runCommand(manager, id, 'npm test');
      finishCommand(manager, id);
      expect(manager.getState(id)).toMatchObject({ status: 'IDLE', todo: true, notification: { source: 'COMMAND_EXIT' } });
    });

    it('claiming a seen command finish suppresses the COMMAND_EXIT ring', async () => {
      const id = 'claim-command-exit';
      armCommandExit(manager, id);
      expect(manager.getState(id).status).toBe('COMMAND_EXIT_ARMED');
      const handle = manager.awaitCompletion(id, { until: 'exit', timeoutMs: NEVER });
      finishCommand(manager, id);
      expect(await handle.promise).toMatchObject({ kind: 'resolved', cause: 'exit' });
      expect(manager.getState(id)).toMatchObject({ status: 'IDLE', todo: false, notification: null });
    });

    it('dispatches the command finish on PTY exit before any ring rule runs', async () => {
      const claimed = 'pty-exit-claimed';
      armCommandExit(manager, claimed);
      const handle = manager.awaitCompletion(claimed, { until: 'exit', timeoutMs: NEVER });
      manager.onExit(claimed, 1);
      expect(await handle.promise).toMatchObject({ kind: 'resolved', cause: 'exit' });
      expect(manager.getState(claimed)).toMatchObject({ todo: false, notification: null, episode: null });

      const id = 'pty-exit-dispatch';
      armCommandExit(manager, id);
      manager.onExit(id, 1);
      expect(manager.getState(id)).toMatchObject({
        status: 'ALERT_RINGING',
        notification: { source: 'COMMAND_EXIT', title: 'Command finished', body: 'pnpm build exited 1' },
      });
    });

    it('drops an unclaimed stopped completion', () => {
      const id = 'stopped-unclaimed';
      report(manager, id, 'working');
      report(manager, id, 'idle');
      expect(manager.getState(id)).toMatchObject({ status: 'IDLE', todo: false, notification: null, episode: null });
    });
  });

  // --- Await (`docs/specs/alert.md` -> Await) ---

  describe('awaitCompletion', () => {
    it('keeps the grace window at the 2s the dor await narrative prints', () => {
      // `dor/src/commands/await.ts` renders its grace window as a literal
      // because the CLI bundle cannot import lib.
      expect(AWAIT_GRACE_MS).toBe(2_000);
    });

    // 1. At arrival.

    it.each(['blocked', 'done', 'error'] as const)('resolves %s at once under rest on a standing record, withdrawing nothing', async (state) => {
      const id = `await-standing-${state}`;
      report(manager, id, state);
      manager.acknowledge(id, { input: false });
      const before = manager.getState(id);
      const handle = manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER });
      expect(await handle.promise).toEqual({ kind: 'resolved', cause: state, waitedMs: 0 });
      expect(manager.getState(id)).toEqual({ ...before, awaited: false });
    });

    it('resolves on a status ring, withdrawing it, and names the most urgent record', async () => {
      const id = 'await-status-ring';
      report(manager, id, 'done', { id: 'a' });
      report(manager, id, 'blocked', { id: 'b', kind: 'permission' });
      expect(await manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER }).promise)
        .toEqual({ kind: 'resolved', cause: 'blocked', waitedMs: 0 });
      expect(manager.getState(id)).toMatchObject({ status: 'IDLE', todo: false, notification: null });
    });

    it('leaves a status ring alone under --until exit', async () => {
      const id = 'await-exit-status';
      runCommand(manager, id, 'claude');
      report(manager, id, 'done');
      const outcome = watch(manager.awaitCompletion(id, { until: 'exit', timeoutMs: NEVER }));
      expect(await outcome()).toBeNull();
      expect(manager.getState(id).status).toBe('ALERT_RINGING');
    });

    it('leaves a TODO the human already had when it consumes a ring', async () => {
      const id = 'await-keeps-earlier-todo';
      manager.notifyFromProtocol(id, { source: 'OSC 777', title: 'earlier', body: null });
      manager.dismissAlert(id);
      manager.notifyFromProtocol(id, { source: 'OSC 9', title: null, body: 'later' });
      const handle = manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER });
      expect(await handle.promise).toMatchObject({ kind: 'resolved', cause: 'bell' });
      expect(manager.getState(id)).toMatchObject({ episode: null, todo: true, notification: { source: 'OSC 777', title: 'earlier', body: null } });
    });

    it('leaves no TODO whether the report arrived before or after the await parked', async () => {
      const parked = manager.awaitCompletion('await-first', { until: 'rest', timeoutMs: NEVER });
      manager.notifyFromProtocol('await-first', { source: 'OSC 9', title: null, body: 'done' });
      expect(await parked.promise).toMatchObject({ kind: 'resolved', cause: 'bell' });

      manager.notifyFromProtocol('bell-first', { source: 'OSC 9', title: null, body: 'done' });
      const consumed = manager.awaitCompletion('bell-first', { until: 'rest', timeoutMs: NEVER });
      expect(await consumed.promise).toEqual({ kind: 'resolved', cause: 'bell', waitedMs: 0 });

      for (const id of ['await-first', 'bell-first']) {
        expect(manager.getState(id)).toMatchObject({ status: 'IDLE', todo: false, notification: null, awaited: false });
      }
    });

    it('resolves on a latched command-exit ring under either wake condition', async () => {
      for (const until of ['rest', 'exit'] as const) {
        const id = `await-standing-exit-${until}`;
        ringFrom(id, 'exit');
        expect(await manager.awaitCompletion(id, { until, timeoutMs: NEVER }).promise).toEqual({ kind: 'resolved', cause: 'exit', waitedMs: 0 });
        expect(manager.getState(id)).toMatchObject({ status: 'IDLE', todo: false, notification: null });
      }
    });

    it('leaves a stale command-exit ring alone while a new command is running', async () => {
      const id = 'await-stale-exit-ring';
      ringFrom(id, 'exit');
      runCommand(manager, id, 'npm test');
      const outcome = watch(manager.awaitCompletion(id, { until: 'exit', timeoutMs: NEVER }));
      expect(await outcome()).toBeNull();
      expect(manager.getState(id).status).toBe('ALERT_RINGING');
      finishCommand(manager, id);
      expect(await outcome()).toMatchObject({ kind: 'resolved', cause: 'exit' });
    });

    it('leaves a standing bell alone under --until exit and keeps waiting', async () => {
      const id = 'await-exit-ignores-standing-bell';
      runCommand(manager, id);
      manager.notifyFromProtocol(id, { source: 'OSC 9', title: null, body: 'warning' });
      const outcome = watch(manager.awaitCompletion(id, { until: 'exit', timeoutMs: NEVER }));
      expect(await outcome()).toBeNull();
      expect(manager.getState(id)).toMatchObject({ status: 'ALERT_RINGING', todo: false, awaited: true });
    });

    it('never acknowledges, so the next completion still rings the human', async () => {
      const id = 'await-does-not-acknowledge';
      ringFrom(id, 'report');
      expect(await manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER }).promise).toMatchObject({ cause: 'bell' });
      manager.notifyFromProtocol(id, REPORT);
      expect(manager.getState(id).status).toBe('ALERT_RINGING');
    });

    // 2. Claiming the first qualifying completion.

    it.each([
      ['blocked', { kind: 'permission', msg: 'approve' }],
      ['done', {}],
      ['error', {}],
    ] as const)('claims a %s status under rest, before any ring rule runs', async (state, fields) => {
      const id = `await-claims-${state}`;
      runCommand(manager, id, 'claude');
      report(manager, id, 'working');
      const handle = manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER });
      vi.advanceTimersByTime(4_000);
      report(manager, id, state, fields);
      expect(await handle.promise).toEqual({ kind: 'resolved', cause: state, waitedMs: 4_000 });
      expect(manager.getState(id)).toMatchObject({ status: 'IDLE', todo: false, notification: null, awaited: false });
    });

    it('claims stopped work as idle: a record going idle, a cycle ending, the tracker going quiet', async () => {
      const record = 'await-stopped-record';
      report(manager, record, 'working');
      const first = manager.awaitCompletion(record, { until: 'rest', timeoutMs: NEVER });
      report(manager, record, 'idle');
      expect(await first.promise).toMatchObject({ kind: 'resolved', cause: 'idle' });

      const cycle = 'await-stopped-cycle';
      manager.updateProtocolProgress(cycle, { state: 'normal', percent: 10 });
      const second = manager.awaitCompletion(cycle, { until: 'rest', timeoutMs: NEVER });
      manager.updateProtocolProgress(cycle, { state: 'normal', percent: 100 });
      expect(await second.promise).toMatchObject({ kind: 'resolved', cause: 'idle' });

      const tracker = 'await-stopped-tracker';
      runCommand(manager, tracker, 'claude');
      paint(manager, tracker);
      const third = manager.awaitCompletion(tracker, { until: 'rest', timeoutMs: NEVER });
      paint(manager, tracker, 3_000);
      fallQuiet();
      expect(await third.promise).toMatchObject({ kind: 'resolved', cause: 'idle', waitedMs: 5_000 });
      expect(manager.getState(tracker)).toMatchObject({ status: 'IDLE', todo: false, notification: null });
    });

    it('takes no stopped from the report that starts reporting over inferred work', async () => {
      const id = 'await-reporting-starts';
      runCommand(manager, id, 'claude');
      paint(manager, id);
      const handle = manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER });
      const outcome = watch(handle);
      report(manager, id, 'idle');
      expect(await outcome()).toBeNull();
      report(manager, id, 'working');
      report(manager, id, 'done');
      expect(await outcome()).toMatchObject({ kind: 'resolved', cause: 'done' });
    });

    it('takes no stopped when work ends with a record asking for the user', async () => {
      const id = 'await-no-stopped';
      report(manager, id, 'working');
      const handle = manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER });
      report(manager, id, 'done');
      expect(await handle.promise).toMatchObject({ cause: 'done' });
    });

    it('resolves exit on a command finish under --until rest', async () => {
      const id = 'await-rest-finish';
      runCommand(manager, id);
      const handle = manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER });
      vi.advanceTimersByTime(4_000);
      finishCommand(manager, id, 2);
      expect(await handle.promise).toEqual({ kind: 'resolved', cause: 'exit', waitedMs: 4_000 });
    });

    it('ignores a bell, a status, and stopped work under --until exit, then resolves on the finish', async () => {
      const id = 'await-exit-strict';
      runCommand(manager, id, 'claude');
      const outcome = watch(manager.awaitCompletion(id, { until: 'exit', timeoutMs: NEVER }));
      manager.notifyFromProtocol(id, { source: 'OSC 9', title: null, body: 'deprecation warning' });
      report(manager, id, 'working');
      report(manager, id, 'idle');
      report(manager, id, 'done');
      expect(await outcome()).toBeNull();
      finishCommand(manager, id);
      expect(await outcome()).toMatchObject({ kind: 'resolved', cause: 'exit' });
    });

    // 3. Grace window.

    it('resolves idle when nothing is running and nothing starts', async () => {
      for (const until of ['rest', 'exit'] as const) {
        const id = `await-idle-${until}`;
        const outcome = watch(manager.awaitCompletion(id, { until, timeoutMs: NEVER }));
        vi.advanceTimersByTime(AWAIT_GRACE_MS - 1);
        expect(await outcome()).toBeNull();
        vi.advanceTimersByTime(1);
        expect(await outcome()).toEqual({ kind: 'resolved', cause: 'idle', waitedMs: AWAIT_GRACE_MS });
      }
    });

    it('parks on phase working under rest, at arrival or in its grace, but not under exit', async () => {
      report(manager, 'await-working-arrival', 'working');
      const atArrival = watch(manager.awaitCompletion('await-working-arrival', { until: 'rest', timeoutMs: NEVER }));
      const rest = watch(manager.awaitCompletion('await-grace-rest', { until: 'rest', timeoutMs: NEVER }));
      const strict = watch(manager.awaitCompletion('await-grace-exit', { until: 'exit', timeoutMs: NEVER }));
      report(manager, 'await-grace-rest', 'working');
      report(manager, 'await-grace-exit', 'working');
      vi.advanceTimersByTime(AWAIT_GRACE_MS);
      expect(await atArrival()).toBeNull();
      expect(await rest()).toBeNull();
      expect(await strict()).toEqual({ kind: 'resolved', cause: 'idle', waitedMs: AWAIT_GRACE_MS });
    });

    it.each(['exit', 'rest'] as const)('cancels the grace window on a command start under --until %s', async (until) => {
      const id = `await-grace-command-start-${until}`;
      const outcome = watch(manager.awaitCompletion(id, { until, timeoutMs: NEVER }));
      runCommand(manager, id);
      vi.advanceTimersByTime(AWAIT_GRACE_MS * 2);
      expect(await outcome()).toBeNull();
      finishCommand(manager, id);
      expect(await outcome()).toMatchObject({ kind: 'resolved', cause: 'exit' });
    });

    // 4. Timeout.

    it('times out host-side on the caller ceiling', async () => {
      const id = 'await-timeout';
      runCommand(manager, id);
      const outcome = watch(manager.awaitCompletion(id, { until: 'exit', timeoutMs: 10_000 }));
      vi.advanceTimersByTime(9_999);
      expect(await outcome()).toBeNull();
      vi.advanceTimersByTime(1);
      expect(await outcome()).toEqual({ kind: 'timeout', waitedMs: 10_000 });
    });

    it('refuses a nonsensical ceiling instead of installing a broken timer', async () => {
      const id = 'await-bad-timeout';
      for (const timeoutMs of [Number.NaN, 0, -1, Number.POSITIVE_INFINITY, MAX_AWAIT_TIMEOUT_MS + 1, 3_000_000_000]) {
        expect(await manager.awaitCompletion(id, { until: 'rest', timeoutMs }).promise).toEqual({ kind: 'cancelled', waitedMs: 0 });
      }
      expect(manager.getState(id).awaited).toBe(false);
    });

    // 5. Death.

    it('reports the command exit first when the PTY dies mid-run', async () => {
      const id = 'await-pty-exit-running';
      runCommand(manager, id);
      const handle = manager.awaitCompletion(id, { until: 'exit', timeoutMs: NEVER });
      vi.advanceTimersByTime(3_000);
      manager.onExit(id, 1);
      expect(await handle.promise).toEqual({ kind: 'resolved', cause: 'exit', waitedMs: 3_000 });
    });

    it('reports death, never idle, when the PTY exits under a working record with no command', async () => {
      const id = 'await-pty-exit-working';
      report(manager, id, 'working');
      const handle = manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER });
      manager.onExit(id, 0);
      expect(await handle.promise).toEqual({ kind: 'died', waitedMs: 0 });
    });

    it('reports death when the PTY exits with nothing running', async () => {
      const id = 'await-pty-exit-idle';
      const handle = manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER });
      vi.advanceTimersByTime(200);
      manager.onExit(id, 0);
      expect(await handle.promise).toEqual({ kind: 'died', waitedMs: 200 });
    });

    it('does not rebuild a removed Session from anything already in flight', () => {
      const id = 'removed-then-noisy';
      runCommand(manager, id, 'claude');
      manager.remove(id);

      manager.onData(id);
      press(manager, id);
      manager.applyTerminalSemanticEvents(id, [{ type: 'title', title: { title: 'bye', source: 'osc2', updatedAt: 0 } }]);
      manager.notifyFromProtocol(id, REPORT);
      manager.updateProtocolProgress(id, { state: 'normal', percent: 50 });
      report(manager, id, 'done');
      manager.terminalReset(id);
      manager.toggleTodo(id);
      expect(manager.getState(id)).toEqual(DEFAULT_ALERT_STATE);

      // A replacement pane reusing the id is a new generation.
      manager.restart(id);
      report(manager, id, 'working');
      expect(manager.getState(id).phase).toBe('working');
    });

    it('reports death when the Session is removed', async () => {
      const id = 'await-removed';
      runCommand(manager, id);
      const handle = manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER });
      vi.advanceTimersByTime(1_000);
      manager.remove(id);
      expect(await handle.promise).toEqual({ kind: 'died', waitedMs: 1_000 });
    });

    it('cancels everything still parked when the manager is disposed', async () => {
      const id = 'await-disposed';
      runCommand(manager, id);
      const handle = manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER });
      manager.dispose();
      expect(await handle.promise).toEqual({ kind: 'cancelled', waitedMs: 0 });
    });

    // 6. Cancellation.

    it('cancels a parked await and ignores a cancel after it settled', async () => {
      const id = 'await-cancel';
      runCommand(manager, id);
      const cancelled = manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER });
      vi.advanceTimersByTime(750);
      cancelled.cancel();
      expect(await cancelled.promise).toEqual({ kind: 'cancelled', waitedMs: 750 });

      const delivered = manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER });
      manager.notifyFromProtocol(id, { source: 'OSC 9', title: null, body: 'done' });
      delivered.cancel();
      expect(await delivered.promise).toMatchObject({ kind: 'resolved', cause: 'bell' });
      expect(manager.getState(id)).toMatchObject({ todo: false, notification: null, awaited: false });
    });

    // 7. Independence.

    it('delivers one completion to every await parked on the Session', async () => {
      const id = 'await-two-waiters';
      runCommand(manager, id, 'claude');
      const first = manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER });
      const second = watch(manager.awaitCompletion(id, { until: 'exit', timeoutMs: NEVER }));
      report(manager, id, 'done');
      expect(await first.promise).toMatchObject({ kind: 'resolved', cause: 'done' });
      expect(await second()).toBeNull();
      expect(manager.getState(id).awaited).toBe(true);
      finishCommand(manager, id);
      expect(await second()).toMatchObject({ kind: 'resolved', cause: 'exit' });
      expect(manager.getState(id).awaited).toBe(false);
    });

    it('wakes two identical awaits on the same completion', async () => {
      const id = 'await-two-identical';
      runCommand(manager, id);
      const first = manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER });
      const second = manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER });
      manager.notifyFromProtocol(id, { source: 'OSC 9', title: null, body: 'done' });
      expect(await first.promise).toMatchObject({ kind: 'resolved', cause: 'bell' });
      expect(await second.promise).toMatchObject({ kind: 'resolved', cause: 'bell' });
    });

    // 8. The public flag.

    it('publishes awaited on every register and every settlement path', async () => {
      const id = 'await-flag';
      const flags: boolean[] = [];
      manager.onStateChange((_id, state) => { if (_id === id) flags.push(state.awaited); });
      runCommand(manager, id);
      // Nothing a realm reads changed, so nothing was sent.
      expect(flags).toEqual([]);

      const timedOut = manager.awaitCompletion(id, { until: 'rest', timeoutMs: 5_000 });
      expect(flags.at(-1)).toBe(true);
      vi.advanceTimersByTime(5_000);
      expect(await timedOut.promise).toMatchObject({ kind: 'timeout' });
      expect(flags.at(-1)).toBe(false);

      const cancelled = manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER });
      expect(flags.at(-1)).toBe(true);
      cancelled.cancel();
      expect(await cancelled.promise).toMatchObject({ kind: 'cancelled' });
      expect(flags.at(-1)).toBe(false);

      const resolved = manager.awaitCompletion(id, { until: 'rest', timeoutMs: NEVER });
      expect(flags.at(-1)).toBe(true);
      manager.notifyFromProtocol(id, { source: 'OSC 9', title: null, body: 'done' });
      expect(await resolved.promise).toMatchObject({ kind: 'resolved', cause: 'bell' });
      expect(flags.at(-1)).toBe(false);
    });
  });
});
