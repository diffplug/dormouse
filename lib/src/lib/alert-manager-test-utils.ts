/**
 * Drivers and fixtures the suites that feed an `AlertManager` share
 * (`alert-manager.test.ts`, `alert-engagement.test.ts`,
 * `alert-resumed-output.test.ts`, the host suites). Each driver takes the
 * manager it drives and runs under fake timers.
 */
import { vi } from 'vitest';
import type { ActivityNotification, AlertManager } from './alert-manager';
import type { ProgramRecord, ProgramReport, ProgramState } from './program-status';

/** The viewer a suite reports for when one renderer realm is enough. */
export const VIEWER = 'viewer';

/** A terminal report asking for the human, as `OSC 9` parses. */
export const REPORT: ActivityNotification = { source: 'OSC 9', title: null, body: 'needs input' };

/** The user is present, `viewer` pointing at `id` (`docs/specs/alert.md` -> Engagement). */
export function engage(manager: AlertManager, id: string, viewer = VIEWER): void {
  manager.setViewer(viewer, { present: true, focusId: id });
}

/** An explicit disengage: focus moved off, or the window left. */
export function leave(manager: AlertManager, viewer = VIEWER): void {
  manager.setViewer(viewer, { present: false, focusId: null }, 'leave');
}

/** Presence lapses from inactivity while `id` keeps the focus. */
export function goIdle(manager: AlertManager, id: string, viewer = VIEWER): void {
  manager.setViewer(viewer, { present: false, focusId: id }, 'idle');
}

/** A key the user presses, through the human-input path: acknowledged with input. */
export function press(manager: AlertManager, id: string): void {
  manager.onWrite(id, 'x', { userInput: true });
}

/** Start `commandLine` the way a typed command starts: the Enter that runs it,
 *  then shell integration's line and start. */
export function runCommand(manager: AlertManager, id: string, commandLine = 'pnpm build'): void {
  manager.onWrite(id, '\r');
  manager.applyTerminalSemanticEvents(id, [
    { type: 'commandLine', commandLine },
    { type: 'commandStart', source: 'osc633_E', startedAt: Date.now() },
  ]);
}

/** The foreground command finishes; `promptStart` also draws the next prompt. */
export function finishCommand(
  manager: AlertManager,
  id: string,
  exitCode = 0,
  { promptStart = false }: { promptStart?: boolean } = {},
): void {
  manager.applyTerminalSemanticEvents(id, [
    { type: 'commandFinish', exitCode },
    ...(promptStart ? [{ type: 'promptStart' as const }] : []),
  ]);
}

/** Every episode id `id` publishes from now on, added as it is published. */
export function collectEpisodes(manager: AlertManager, id: string): Set<string> {
  const episodes = new Set<string>();
  manager.onStateChange((changed, state) => {
    if (changed === id && state.episode) episodes.add(state.episode.id);
  });
  return episodes;
}

/** Run `commandLine` seen and then left: armed, so its exit rings. */
export function armCommandExit(manager: AlertManager, id: string, commandLine = 'pnpm build'): void {
  engage(manager, id);
  runCommand(manager, id, commandLine);
  leave(manager);
}

/** An `OSC 7501` record: the root unless `fields` names an `id`. */
export function programRecord(state: ProgramState, fields: Partial<ProgramRecord> = {}): ProgramRecord {
  return { id: '', state, kind: null, progress: null, app: null, title: null, msg: null, ...fields };
}

/** One `OSC 7501` report setting a record, as the parser hands it over. */
export function setRecord(state: ProgramState, fields: Partial<ProgramRecord> = {}): ProgramReport {
  return { op: 'set', record: programRecord(state, fields) };
}

/** The program reports `state` for a record (the root unless `fields.id`). */
export function report(manager: AlertManager, id: string, state: ProgramState, fields: Partial<ProgramRecord> = {}): void {
  manager.applyProgramReport(id, setRecord(state, fields));
}

/** Painting output every `every` ms for `ms`: sustained, so the output tracker turns busy. */
export function paint(manager: AlertManager, id: string, ms = 1_200, every = 100): void {
  manager.onData(id);
  for (let elapsed = 0; elapsed < ms; elapsed += every) {
    vi.advanceTimersByTime(every);
    manager.onData(id);
  }
}

/** Silence long enough for the output tracker to go quiet. */
export function fallQuiet(): void {
  vi.advanceTimersByTime(2_000);
}
