import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { AlertManager } from './alert-manager';
import { createAlertDeliveryScheduler, type AlertDeliveryScheduler } from './alert-delivery-scheduler';
import { DEFAULT_ALERT_SETTINGS } from './alert-settings-model';
import { armCommandExit, engage, fallQuiet, finishCommand, goIdle, paint, REPORT, report, runCommand } from './alert-manager-test-utils';
import { toPersistedAlertState } from './session-types';
import { createOwnerPtyStream } from '../host/owner-pty';

const ID = 'resumed-work';
const AGENT = 'codex';
const DELAY = 10_000;
let manager: AlertManager;
let scheduler: AlertDeliveryScheduler;
let spoken: Mock<(id: string, episodeId: string) => void>;
let pushed: Mock<(id: string, title: string) => void>;

beforeEach(() => {
  vi.useFakeTimers();
  spoken = vi.fn();
  pushed = vi.fn();
  manager = new AlertManager();
  runCommand(manager, ID, AGENT);
  scheduler = createAlertDeliveryScheduler({ manager, speak: spoken, push: pushed });
  scheduler.setDefaults({ ...DEFAULT_ALERT_SETTINGS, speakEnabled: true, speakDelayMs: DELAY, pushEnabled: true, pushDelayMs: DELAY });
});
afterEach(() => {
  scheduler.dispose();
  manager.dispose();
  vi.useRealTimers();
});

function ownerStream() {
  return createOwnerPtyStream(ID, {
    alerts: manager, colorProvider: () => null,
    onToolEvents() {}, onSemanticEvents() {}, writeResponse() {}, onClipboardOffer() {}, onChunk() {},
  });
}

describe('owed alerts during resumed output', () => {
  it('keeps a report ringing through resumed output, delivering once on its original deadlines', () => {
    manager.notifyFromProtocol(ID, REPORT);
    const episode = manager.getState(ID).episode;
    // Another turn starts, and runs for two minutes.
    paint(manager, ID, 120_000, 500);
    expect(manager.getState(ID)).toMatchObject({ status: 'ALERT_RINGING', episode, phase: 'working' });
    expect(spoken).toHaveBeenCalledExactlyOnceWith(ID, episode!.id);
    expect(pushed).toHaveBeenCalledOnce();
    fallQuiet();
    expect(manager.getState(ID)).toMatchObject({ status: 'ALERT_RINGING', episode, phase: null });
    expect(spoken).toHaveBeenCalledOnce();
  });

  it('keeps the richest detail across resumed output and new reports', () => {
    manager.notifyFromProtocol(ID, REPORT);
    paint(manager, ID);
    manager.notifyFromProtocol(ID, { source: 'BEL', title: 'Terminal bell', body: null });
    expect(manager.getState(ID)).toMatchObject({ status: 'ALERT_RINGING', notification: REPORT });
  });

  it('keeps a showing ring when an engaged command exit is held beside it', () => {
    armCommandExit(manager, ID, AGENT);
    manager.notifyFromProtocol(ID, REPORT);
    paint(manager, ID);
    engage(manager, ID);
    finishCommand(manager, ID);
    const kept = manager.getState(ID);
    expect(kept).toMatchObject({ status: 'ALERT_RINGING' });
    goIdle(manager, ID);
    expect(manager.getState(ID)).toMatchObject({ status: 'ALERT_RINGING', episode: kept.episode });
  });

  it('shows and saves the remaining exit when an await consumes the richer report', async () => {
    armCommandExit(manager, ID, AGENT);
    manager.notifyFromProtocol(ID, REPORT);
    const episode = manager.getState(ID).episode;
    finishCommand(manager, ID, 2);
    expect(await manager.awaitCompletion(ID, { until: 'rest', timeoutMs: 60_000 }).promise).toMatchObject({ cause: 'bell' });
    const state = manager.getState(ID);
    expect(state).toMatchObject({ status: 'ALERT_RINGING', episode, notification: { source: 'COMMAND_EXIT' } });
    expect(toPersistedAlertState(state)).toMatchObject({ todo: true, notification: { source: 'COMMAND_EXIT' } });
  });

  it('keeps a report ringing once an await consumes the exit beside it', async () => {
    armCommandExit(manager, ID, AGENT);
    manager.notifyFromProtocol(ID, REPORT);
    finishCommand(manager, ID);
    expect(await manager.awaitCompletion(ID, { until: 'exit', timeoutMs: 60_000 }).promise).toMatchObject({ cause: 'exit' });
    expect(manager.getState(ID)).toMatchObject({ status: 'ALERT_RINGING', notification: REPORT });
  });

  it('shows a notification followed by an isolated redraw in the same PTY read', () => {
    ownerStream().write('\x1b]9;needs input\x07final spinner frame');
    expect(manager.getState(ID)).toMatchObject({ status: 'ALERT_RINGING', notification: { body: 'needs input' } });
  });

  it('persists an unacknowledged ring as TODO, and never a blocked one', () => {
    manager.notifyFromProtocol(ID, REPORT);
    paint(manager, ID);
    expect(toPersistedAlertState(manager.getState(ID))).toMatchObject({ todo: true, notification: REPORT });

    const blocked = 'resumed-blocked';
    report(manager, blocked, 'blocked', { kind: 'permission' });
    expect(toPersistedAlertState(manager.getState(blocked))).toMatchObject({ status: 'ALERT_RINGING', todo: false });
  });

  it.each(['acknowledge', 'dismiss', 'clearTodo', 'remove'] as const)('clears a ring on %s without stale delivery', (action) => {
    manager.notifyFromProtocol(ID, REPORT);
    paint(manager, ID);
    if (action === 'acknowledge') manager.acknowledge(ID, { input: false });
    else if (action === 'dismiss') manager.dismissAlert(ID);
    else manager[action](ID);
    vi.advanceTimersByTime(60_000);
    expect(manager.getState(ID).episode).toBeNull();
    expect(spoken).not.toHaveBeenCalled();
    expect(pushed).not.toHaveBeenCalled();
  });

  it('delivers a status ring once, and withdraws it undelivered when the record moves on first', () => {
    report(manager, ID, 'done');
    vi.advanceTimersByTime(DELAY);
    expect(spoken).toHaveBeenCalledOnce();

    const other = 'resumed-withdrawn';
    report(manager, other, 'blocked', { kind: 'question' });
    report(manager, other, 'working');
    vi.advanceTimersByTime(DELAY);
    expect(spoken).toHaveBeenCalledOnce();
  });
});

describe('output that paints nothing', () => {
  it('goes quiet when a busy agent only polls the cursor position', () => {
    const stream = ownerStream();
    for (let elapsed = 0; elapsed < 1_500; elapsed += 100) {
      vi.advanceTimersByTime(100);
      stream.write('working');
    }
    expect(manager.getState(ID).phase).toBe('working');
    for (let elapsed = 0; elapsed < 10_000; elapsed += 200) {
      vi.advanceTimersByTime(200);
      stream.write('\x1b[?6n');
    }
    expect(manager.getState(ID)).toMatchObject({ phase: null, status: 'IDLE', episode: null });
  });

  it('never shows an idle agent working for frames that only move the cursor', () => {
    const stream = ownerStream();
    for (let elapsed = 0; elapsed < 3_000; elapsed += 50) {
      vi.advanceTimersByTime(50);
      stream.write('\x1b[?2026h\x1b[39m\x1b[49m\x1b[0m\x1b[51;3H\x1b[?25h\x1b[?2026l');
    }
    expect(manager.getState(ID)).toMatchObject({ phase: null, episode: null });
  });
});
