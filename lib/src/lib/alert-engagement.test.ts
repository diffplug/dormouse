import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertManager, type ActivityNotification, type AwaitOutcome } from './alert-manager';
import { applyTerminalEvents, TerminalProtocolParser } from './terminal-protocol';
import { cfg } from '../cfg';
import { collectEpisodes, engage, finishCommand, goIdle, leave, paint, press, report, runCommand, VIEWER } from './alert-manager-test-utils';
import { alertedPty, createOwnerPtyStream } from '../host/owner-pty';

/**
 * Engagement (`docs/specs/alert.md` -> Engagement): presence and focus arrive
 * per viewer, a completion on an engaged Session is held, and what ends the
 * engagement decides whether the held completion rings or is dropped.
 */

const PANE = 'pane';
const OTHER = 'other';
/** A second viewer that engages nothing, as VS Code's window is. */
const WINDOW = 'window';

const PERMISSION: ActivityNotification = { source: 'OSC 9', title: null, body: 'Claude needs your permission' };
const BELL: ActivityNotification = { source: 'BEL', title: 'Terminal bell', body: null };

let manager: AlertManager;

beforeEach(() => {
  vi.useFakeTimers();
  manager = new AlertManager();
});

afterEach(() => {
  manager.dispose();
  vi.useRealTimers();
});

/** Output every `everyMs` for `ms`. */
function output(id: string, ms: number, everyMs = 100): void {
  for (let t = 0; t < ms; t += everyMs) {
    vi.advanceTimersByTime(everyMs);
    manager.onData(id);
  }
}

/** One keystroke into the pane, echoed a few ms later. */
function keystroke(id: string): void {
  press(manager, id);
  vi.advanceTimersByTime(8);
  manager.onData(id);
}

/** Type at ~7 keys a second for `ms`. */
function typeFor(id: string, ms: number): void {
  for (let t = 0; t < ms; t += 140) {
    keystroke(id);
    vi.advanceTimersByTime(132);
  }
}

function ringing(id: string): boolean {
  return manager.getState(id).status === 'ALERT_RINGING';
}

/** One step of a replayed timeline, due `at` ms in. */
interface Step { at: number; step: () => void }

function at(ms: number, step: () => void): Step {
  return { at: ms, step };
}

/**
 * Runs `steps` in time order, ties in list order, advancing the clock between
 * them; each `to` resumes where the last one stopped.
 */
function player(steps: Step[]): { to(ms: number): void } {
  const queue = [...steps].sort((a, b) => a.at - b.at);
  let now = 0;
  return {
    to(ms) {
      while (queue.length > 0 && queue[0].at <= ms) {
        const next = queue.shift()!;
        vi.advanceTimersByTime(next.at - now);
        now = next.at;
        next.step();
      }
      vi.advanceTimersByTime(ms - now);
      now = ms;
    },
  };
}

describe('held completions', () => {
  it.each([
    ['report', (id: string) => manager.notifyFromProtocol(id, PERMISSION)],
    ['status', (id: string) => { runCommand(manager, id, 'claude'); report(manager, id, 'working'); report(manager, id, 'done'); }],
    ['exit', (id: string) => { runCommand(manager, id, 'pnpm build'); finishCommand(manager, id, 0, { promptStart: true }); }],
  ] as const)('holds a %s while engaged as a TODO and rings it once presence lapses from inactivity', (_kind, complete) => {
    engage(manager, PANE);
    complete(PANE);
    expect(ringing(PANE)).toBe(false);
    expect(manager.getState(PANE).todo).toBe(true);

    goIdle(manager, PANE);
    vi.advanceTimersByTime(5_000);
    expect(manager.getState(PANE)).toMatchObject({ status: 'ALERT_RINGING', todo: true });
  });

  it('rings a held completion at once when its viewer goes idle, though focus moved away', () => {
    engage(manager, PANE);
    manager.notifyFromProtocol(PANE, PERMISSION);

    manager.setViewer(VIEWER, { present: false, focusId: OTHER }, 'idle');
    expect(manager.getState(PANE)).toMatchObject({ status: 'ALERT_RINGING', todo: true, notification: PERMISSION });
  });

  it.each([
    ['the window leaving', () => leave(manager)],
    ['the viewer going away', () => manager.removeViewer(VIEWER)],
  ] as const)('rings a held completion once the whole host is absent: %s', (_how, goAway) => {
    engage(manager, PANE);
    manager.notifyFromProtocol(PANE, PERMISSION);

    goAway();
    vi.advanceTimersByTime(cfg.alert.leaveGrace - 1);
    expect(manager.getState(PANE).status).not.toBe('ALERT_RINGING');
    vi.advanceTimersByTime(1);
    expect(manager.getState(PANE)).toMatchObject({ status: 'ALERT_RINGING', todo: true, notification: PERMISSION });
  });

  it.each([
    ['before the leave', true],
    ['after the leave', false],
  ] as const)('rings a held completion when the host window goes too, its report arriving %s', (_order, windowFirst) => {
    manager.setViewer(WINDOW, { present: true, focusId: null });
    engage(manager, PANE);
    manager.notifyFromProtocol(PANE, PERMISSION);

    if (windowFirst) manager.setViewer(WINDOW, { present: false, focusId: null });
    leave(manager);
    vi.advanceTimersByTime(cfg.alert.leaveGrace / 2);
    if (!windowFirst) manager.setViewer(WINDOW, { present: false, focusId: null });
    vi.advanceTimersByTime(cfg.alert.leaveGrace);
    expect(manager.getState(PANE).status).toBe('ALERT_RINGING');
  });

  it('leaves a held completion as its TODO when its viewer leaves while another stays present, as a click into the VS Code editor does', () => {
    manager.setViewer(WINDOW, { present: true, focusId: null });
    engage(manager, PANE);
    manager.notifyFromProtocol(PANE, PERMISSION);

    leave(manager);
    vi.advanceTimersByTime(cfg.alert.leaveGrace);
    manager.setViewer(WINDOW, { present: false, focusId: null });
    vi.advanceTimersByTime(120_000);
    expect(manager.getState(PANE)).toMatchObject({ status: 'IDLE', todo: true, notification: PERMISSION });
  });

  it('keeps holding a completion when its viewer comes back within the grace, to ring on idle', () => {
    engage(manager, PANE);
    manager.notifyFromProtocol(PANE, PERMISSION);

    leave(manager);
    engage(manager, PANE);
    vi.advanceTimersByTime(cfg.alert.leaveGrace);
    expect(manager.getState(PANE).status).not.toBe('ALERT_RINGING');
    goIdle(manager, PANE);
    expect(manager.getState(PANE).status).toBe('ALERT_RINGING');
  });

  it('keeps a new hold when the viewer came back within an old hold\'s grace while the Session was an aux terminal', () => {
    engage(manager, PANE);
    manager.notifyFromProtocol(PANE, PERMISSION);
    leave(manager);
    manager.dismissAlert(PANE);
    manager.setAux(PANE, true);
    engage(manager, PANE);
    manager.setAux(PANE, false);

    manager.notifyFromProtocol(PANE, BELL);
    vi.advanceTimersByTime(cfg.alert.leaveGrace);
    goIdle(manager, PANE);
    expect(ringing(PANE)).toBe(true);
  });

  it.each([
    ['another pane', OTHER],
    ['no terminal', null],
  ] as const)('leaves a held completion as its TODO, never ringing it, when focus moves to %s while present', (_where, focusId) => {
    engage(manager, PANE);
    manager.notifyFromProtocol(PANE, PERMISSION);

    manager.setViewer(VIEWER, { present: true, focusId });
    vi.advanceTimersByTime(120_000);
    leave(manager);
    expect(manager.getState(PANE)).toMatchObject({ status: 'IDLE', todo: true, notification: PERMISSION });
  });

  it('rings a held exit with its exit code', () => {
    engage(manager, PANE);
    runCommand(manager, PANE, 'pnpm build');
    finishCommand(manager, PANE, 2, { promptStart: true });
    expect(ringing(PANE)).toBe(false);
    goIdle(manager, PANE);
    expect(manager.getState(PANE).notification).toEqual({
      source: 'COMMAND_EXIT', title: 'Command finished', body: 'pnpm build exited 2',
    });
  });

  it('escalates with the richest detail it held', () => {
    engage(manager, PANE);
    manager.notifyFromProtocol(PANE, PERMISSION);
    manager.notifyFromProtocol(PANE, BELL);
    goIdle(manager, PANE);
    vi.advanceTimersByTime(5_000);
    expect(manager.getState(PANE).notification).toEqual(PERMISSION);
  });

  it('rings an escalated report at once, though output continues', () => {
    output(PANE, 3_000);
    engage(manager, PANE);
    manager.notifyFromProtocol(PANE, PERMISSION);
    output(PANE, 1_000);

    goIdle(manager, PANE);
    expect(manager.getState(PANE)).toMatchObject({ status: 'ALERT_RINGING', notification: PERMISSION });
  });

  it('acknowledging drops what was held, and the next report rings', () => {
    engage(manager, PANE);
    manager.notifyFromProtocol(PANE, PERMISSION);
    manager.acknowledge(PANE, { input: false });
    goIdle(manager, PANE);
    expect(ringing(PANE)).toBe(false);
    manager.notifyFromProtocol(PANE, { source: 'OSC 99', title: 'Claude Code', body: 'Claude is waiting for your input' });
    expect(ringing(PANE)).toBe(true);
  });

  it.each([
    ['report', 'rest', 'bell', (id: string) => manager.notifyFromProtocol(id, PERMISSION)],
    ['exit', 'exit', 'exit', (id: string) => { runCommand(manager, id, 'pnpm build'); finishCommand(manager, id, 0, { promptStart: true }); }],
    ['status', 'rest', 'done', (id: string) => report(manager, id, 'done')],
  ] as const)('lets an await arriving after a held %s consume it, keeping the TODO the hold set', async (_kind, until, cause, complete) => {
    engage(manager, PANE);
    complete(PANE);

    let outcome: AwaitOutcome | undefined;
    void manager.awaitCompletion(PANE, { until, timeoutMs: 600_000 }).promise.then((value) => { outcome = value; });
    await Promise.resolve();
    expect(outcome?.kind).toBe('resolved');
    expect(outcome?.kind === 'resolved' && outcome.cause).toBe(cause);
    expect(manager.getState(PANE).todo).toBe(true);

    // Consumed, so nothing is left to ring when the user goes idle.
    goIdle(manager, PANE);
    vi.advanceTimersByTime(5_000);
    expect(ringing(PANE)).toBe(false);
  });

  it('drops a held status once its record moves on, leaving the TODO it set', () => {
    engage(manager, PANE);
    report(manager, PANE, 'done');
    report(manager, PANE, 'working');
    goIdle(manager, PANE);
    expect(manager.getState(PANE)).toMatchObject({ status: 'IDLE', todo: true });
  });
});

describe('viewers', () => {
  it('lets no viewer disengage a Session another viewer engages', () => {
    // Two VS Code webviews on one manager: the user clicks into webview B,
    // and webview A's blur arrives after.
    engage(manager, 'p1', 'webview-a');
    runCommand(manager, 'p2', 'cargo build');
    engage(manager, 'p2', 'webview-b');
    leave(manager, 'webview-a');

    finishCommand(manager, 'p2', 0, { promptStart: true });
    expect(ringing('p2')).toBe(false);
  });

  it('derives the command-exit arm from engagement, publishing none of its edges', () => {
    const statuses: string[] = [];
    manager.onStateChange((id, state) => { if (id === PANE) statuses.push(state.status); });
    engage(manager, PANE);
    runCommand(manager, PANE, 'pnpm build');
    expect(manager.getState(PANE).status).toBe('IDLE');

    leave(manager);
    manager.applyTerminalSemanticEvents(PANE, [
      { type: 'title', title: { title: 'Building', source: 'osc2', updatedAt: Date.now() } },
    ]);
    expect(manager.getState(PANE).status).toBe('COMMAND_EXIT_ARMED');
    engage(manager, PANE);
    expect(manager.getState(PANE).status).toBe('IDLE');
    // No realm reads the arm, so its edges send nothing.
    expect(statuses).toEqual([]);
  });

  it('counts an acknowledgement as seeing the running command', () => {
    runCommand(manager, PANE, 'pnpm build');
    expect(manager.getState(PANE).status).toBe('IDLE');
    manager.acknowledge(PANE, { input: false });
    expect(manager.getState(PANE).status).toBe('COMMAND_EXIT_ARMED');
  });
});

describe('acknowledge', () => {
  it('turns TODO off on any keystroke, and leaves it on for a click', () => {
    manager.onData(PANE);
    manager.toggleTodo(PANE);
    manager.acknowledge(PANE, { input: false });
    expect(manager.getState(PANE).todo).toBe(true);

    manager.acknowledge(PANE, { input: true });
    expect(manager.getState(PANE)).toMatchObject({ todo: false, notification: null });
  });

  it('never creates an entry for an id it does not know', () => {
    manager.acknowledge('browser-1', { input: false });
    manager.acknowledge('browser-1', { input: true });
    manager.dismissAlert('browser-1');
    expect(manager.getAllStates().has('browser-1')).toBe(false);
  });
});

describe('echo window', () => {
  it('never shows working from the echo of the user typing', () => {
    runCommand(manager, PANE, 'claude');
    engage(manager, PANE);
    typeFor(PANE, 3_000);
    expect(manager.getState(PANE).phase).toBeNull();

    // The draft is left unsubmitted and the user clicks another pane.
    engage(manager, OTHER);
    vi.advanceTimersByTime(10_000);
    expect(ringing(PANE)).toBe(false);
  });

  it('does not resolve a rest await on a half-typed draft', async () => {
    runCommand(manager, PANE, 'claude');
    const handle = manager.awaitCompletion(PANE, { until: 'rest', timeoutMs: 600_000 });
    let outcome: AwaitOutcome | undefined;
    void handle.promise.then((value) => { outcome = value; });
    typeFor(PANE, 3_000);
    vi.advanceTimersByTime(6_000);
    await Promise.resolve();
    expect(outcome).toBeUndefined();
    handle.cancel();
  });

  it('opens on the first keystroke into a Session that has printed nothing yet', () => {
    press(manager, PANE);
    vi.advanceTimersByTime(5);
    manager.notifyFromProtocol(PANE, BELL);
    expect(ringing(PANE)).toBe(false);
    expect(manager.getState(PANE)).toMatchObject({ todo: false, notification: null });
  });

  it('counts output once the window has passed', () => {
    runCommand(manager, PANE, 'claude');
    press(manager, PANE);
    vi.advanceTimersByTime(cfg.alert.echoWindow);
    output(PANE, 2_000);
    expect(manager.getState(PANE).phase).toBe('working');
  });

  it.each([
    ['the exit Ctrl-C caused', () => { vi.advanceTimersByTime(20); finishCommand(manager, PANE, 130, { promptStart: true }); }],
    ['a bell answering Tab', () => { vi.advanceTimersByTime(5); manager.notifyFromProtocol(PANE, BELL); }],
    ['a command that failed 600 ms after Enter', () => { vi.advanceTimersByTime(600); finishCommand(manager, PANE, 1, { promptStart: true }); }],
  ] as const)('neither rings nor holds %s', (_what, answer) => {
    engage(manager, PANE);
    runCommand(manager, PANE, 'pnpm build');
    manager.acknowledge(PANE, { input: true });
    answer();
    goIdle(manager, PANE);
    expect(ringing(PANE)).toBe(false);
    expect(manager.getState(PANE)).toMatchObject({ todo: false, notification: null });
  });
});

describe('the host input path', () => {
  it('hears each write before it reaches the PTY', () => {
    const order: string[] = [];
    vi.spyOn(manager, 'onWrite').mockImplementation(() => void order.push('alerts'));
    alertedPty(manager, { write: (_id, data) => void order.push(`pty ${data}`) }).write(PANE, 'hi\r');
    expect(order).toEqual(['alerts', 'pty hi\r']);
  });

  it('never rings the repaint a click into an idle agent causes', () => {
    runCommand(manager, PANE, 'claude');
    output(PANE, 800);
    vi.advanceTimersByTime(60_000);
    const episodes = collectEpisodes(manager, PANE);
    engage(manager, PANE);
    manager.acknowledge(PANE, { input: false });
    alertedPty(manager, { write() {} }).write(PANE, '\x1b[I');
    paint(manager, PANE, 2_000);
    leave(manager);
    vi.advanceTimersByTime(60_000);
    expect(episodes.size).toBe(0);
    expect(manager.getState(PANE)).toMatchObject({ todo: false, notification: null, phase: null });
  });
});

/**
 * A synthetic timeline with the timings of a recorded Claude Code 2.1 session
 * (2026-09-23, under `TERM_PROGRAM=iTerm.app`): the user types a prompt,
 * submits it, and sits back without touching anything; Claude asks for
 * permission eight seconds later, then redraws its prompt cursor every 600ms.
 */
describe('walking away from a permission prompt', () => {
  const OSC99 = '\x1b]99;i=6875:d=0:p=title;Claude Code\x1b\\\x1b]99;i=6875:p=body;Claude needs your permission\x1b\\\x1b]99;i=6875:d=1:a=focus;\x1b\\';
  const ENTER_AT = 9_300;

  function replay(untilMs: number): void {
    const parser = new TerminalProtocolParser();
    const steps = [at(0, () => { engage(manager, PANE); runCommand(manager, PANE, 'claude'); })];
    // First paint.
    for (let t = 230; t < 830; t += 100) steps.push(at(t, () => manager.onData(PANE)));
    // The prompt, typed at 40ms a key, each key echoed.
    for (let t = 6_000; t <= 9_000; t += 40) {
      steps.push(at(t, () => press(manager, PANE)), at(t + 7, () => manager.onData(PANE)));
    }
    steps.push(at(ENTER_AT, () => press(manager, PANE)));
    // Working, then the permission prompt drawn.
    for (let t = 9_390; t < 11_960; t += 110) steps.push(at(t, () => manager.onData(PANE)));
    steps.push(at(17_960, () => applyTerminalEvents(manager, PANE, parser.process(OSC99).events)));
    // The idle prompt's cursor redraw.
    for (let t = 12_415; t < untilMs; t += 605) steps.push(at(t, () => manager.onData(PANE)));
    // The renderer's presence lapses 15s after the last input.
    steps.push(at(ENTER_AT + cfg.alert.inactivityTimeout, () => goIdle(manager, PANE)));
    player(steps).to(untilMs);
  }

  it('holds the permission request as a TODO while the user is still there', () => {
    replay(ENTER_AT + cfg.alert.inactivityTimeout - 1);
    expect(ringing(PANE)).toBe(false);
    expect(manager.getState(PANE)).toMatchObject({ todo: true, notification: { body: 'Claude needs your permission' } });
  });

  it('rings it once the user goes idle, through endless redraws', () => {
    replay(ENTER_AT + cfg.alert.inactivityTimeout);
    expect(manager.getState(PANE)).toMatchObject({
      status: 'ALERT_RINGING',
      todo: true,
      notification: { body: 'Claude needs your permission' },
    });
  });
});


/**
 * A Claude Code turn as it reports with `OSC 7501` answered (recorded
 * 2026-11): `working` and `OSC 9;4;3` at Enter, frames while it works,
 * `done` and `OSC 9;4;0` at its end, and an `OSC 99` idle notice 60 s later;
 * asking first, `blocked` with an `msg` and an `OSC 99` 6 s later. Replayed as
 * bytes through the host's parse site and input path.
 */
describe('a Claude Code turn over OSC 7501', () => {
  const ENTER_AT = 8_236;
  const TURN_MS = 4_000;
  const IDLE_NOTICE_AFTER_MS = 60_011;
  const ST = '\x1b\\';
  const IDLE_NOTICE = '\x1b]99;i=3319:d=0:p=title;Claude Code\x07\x1b]99;i=3319:p=body;Claude is waiting for your input\x07\x1b]99;i=3319:d=1:a=focus;\x07';
  const PERMISSION_99 = '\x1b]99;i=6875:d=0:p=title;Claude Code\x1b\\\x1b]99;i=6875:p=body;Claude needs your permission\x1b\\\x1b]99;i=6875:d=1:a=focus;\x1b\\';
  const b64 = (text: string) => btoa(text);
  const DONE: ActivityNotification = { source: 'OSC 7501', title: null, body: null, status: { state: 'done', kind: null } };
  /** The user clicks another pane mid-turn. */
  const MOVED_AWAY = at(ENTER_AT + 600, () => engage(manager, OTHER));

  let emit: (ms: number, data: string) => Step;
  let key: (ms: number, data: string) => Step;
  let episodes: Set<string>;
  let replies: string[];

  beforeEach(() => {
    replies = [];
    const stream = createOwnerPtyStream(PANE, {
      alerts: manager,
      colorProvider: () => null,
      onToolEvents() {},
      onSemanticEvents() {},
      writeResponse: (data) => void replies.push(data),
      onClipboardOffer() {},
      onChunk() {},
    });
    const pty = alertedPty(manager, { write() {} });
    emit = (ms, data) => at(ms, () => stream.write(data));
    key = (ms, data) => at(ms, () => pty.write(PANE, data, { userInput: true }));
    episodes = collectEpisodes(manager, PANE);
  });

  /** The turn on the pane the user starts at, ending in `end` (a report) `TURN_MS` after Enter. */
  function turn(end = `\x1b]7501;state=done${ST}\x1b]9;4;0;\x07`): Step[] {
    const endAt = ENTER_AT + TURN_MS;
    const steps = [
      at(0, () => engage(manager, PANE)),
      emit(0, '\x1b]633;E;claude\x07\x1b]633;C\x07'),
      emit(300, `\x1b]7501;?${ST}`),
      emit(358, `Claude Code\x1b]7501;state=idle${ST}`),
      key(ENTER_AT, '\r'),
      emit(ENTER_AT + 47, `\x1b]7501;state=working${ST}\x1b]9;4;3;\x07`),
      emit(endAt, end),
      emit(endAt + 3, 'Worked for 4s'),
      emit(endAt + IDLE_NOTICE_AFTER_MS, IDLE_NOTICE),
    ];
    for (let t = 6_003; t < 7_900; t += 42) steps.push(key(t, 'x'), emit(t + 12, 'x'));
    for (let t = ENTER_AT + 49; t < endAt; t += 110) steps.push(emit(t, 'frame'));
    return steps;
  }

  it('answers the probe, and shows the turn working', () => {
    const run = player(turn());
    run.to(ENTER_AT + 1_000);
    expect(replies.some((reply) => reply.startsWith('\x1b]7501;?'))).toBe(true);
    expect(manager.getState(PANE)).toMatchObject({ phase: 'working', status: 'IDLE' });
  });

  it('shows the finish as TODO while the user watches, clears it once they type, and the idle notice raises nothing', () => {
    const endAt = ENTER_AT + TURN_MS;
    const typedAt = endAt + 2_000;
    const run = player([...turn(), key(typedAt, 'x'), at(typedAt + cfg.alert.inactivityTimeout, () => goIdle(manager, PANE))]);

    run.to(typedAt - 1);
    expect(manager.getState(PANE)).toMatchObject({ phase: null, todo: true, notification: DONE });
    run.to(endAt + IDLE_NOTICE_AFTER_MS + 1);
    expect(episodes.size).toBe(0);
    expect(manager.getState(PANE)).toMatchObject({ todo: false, notification: null });
  });

  it('rings done once when the user moved away mid-turn, the idle notice adding no second summons', () => {
    const endAt = ENTER_AT + TURN_MS;
    const run = player([...turn(), MOVED_AWAY]);
    run.to(endAt - 1);
    expect(ringing(PANE)).toBe(false);
    run.to(endAt);
    expect(manager.getState(PANE)).toMatchObject({ status: 'ALERT_RINGING', todo: false, notification: DONE });
    run.to(endAt + IDLE_NOTICE_AFTER_MS + 30_000);
    expect(episodes.size).toBe(1);
    expect(manager.getState(PANE).notification).toEqual(DONE);
  });

  it('keeps a click on the ring as its TODO through the idle notice', () => {
    const endAt = ENTER_AT + TURN_MS;
    const clickAt = endAt + 5_000;
    const run = player([
      ...turn(),
      MOVED_AWAY,
      at(clickAt, () => { engage(manager, PANE); manager.acknowledge(PANE, { input: false }); }),
      at(clickAt + cfg.alert.inactivityTimeout, () => goIdle(manager, PANE)),
    ]);
    run.to(endAt + IDLE_NOTICE_AFTER_MS + 1);
    expect(ringing(PANE)).toBe(false);
    expect(manager.getState(PANE)).toMatchObject({ todo: true, notification: DONE });
    expect(episodes.size).toBe(1);
  });

  it('rings once the user, still focused on the pane, has gone idle', () => {
    const idleAt = ENTER_AT + cfg.alert.inactivityTimeout;
    const run = player([...turn(), at(idleAt, () => goIdle(manager, PANE))]);
    run.to(idleAt - 1);
    expect(manager.getState(PANE)).toMatchObject({ todo: true, notification: DONE });
    run.to(idleAt);
    expect(manager.getState(PANE)).toMatchObject({ status: 'ALERT_RINGING', todo: true, notification: DONE });
  });

  it('rings a permission request at once with its message, ignores the OSC 99 after it, and goes when approved', () => {
    const askAt = ENTER_AT + TURN_MS;
    const msg = 'approve Bash: touch hello.txt';
    const steps = [
      ...turn(`\x1b]7501;state=blocked:kind=permission:msg=${b64(msg)}${ST}`).filter((step) => step.at < askAt + IDLE_NOTICE_AFTER_MS),
      MOVED_AWAY,
      emit(askAt + 6_000, PERMISSION_99),
      emit(askAt + 20_000, `\x1b]7501;state=working${ST}`),
    ];
    const run = player(steps);
    run.to(askAt);
    const asked = { status: 'ALERT_RINGING', phase: 'blocked', todo: false, notification: { source: 'OSC 7501', body: msg, status: { state: 'blocked', kind: 'permission' } } };
    expect(manager.getState(PANE)).toMatchObject(asked);
    run.to(askAt + 6_001);
    expect(manager.getState(PANE)).toMatchObject(asked);
    run.to(askAt + 20_000);
    // The ring goes with the record; the seen `claude` stays armed for its exit.
    expect(manager.getState(PANE)).toMatchObject({ status: 'COMMAND_EXIT_ARMED', episode: null, phase: 'working', todo: false, notification: null });
    expect(episodes.size).toBe(1);
  });
});
