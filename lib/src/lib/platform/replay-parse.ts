import { collectTerminalSemanticEvents, TerminalProtocolParser } from '../terminal-protocol';
import { applyTerminalSemanticEvents } from '../terminal-state-store';
import { themeColorProvider } from '../terminal-theme';
import { forgetToolReports, recordToolEvents, type ToolEvent } from '../tool-events';
import { readToolLaunchLine, type ToolLaunchCommand } from '../tool-run-keys';
import type { PlatformAdapter } from './types';

/** How long a replay collection waits for the host's name before parsing
 *  without it, as today: an OSC 7 naming any host then reads as remote. */
export const REPLAY_HOST_TIMEOUT_MS = 500;

/** The host machine's name, from its `terminalContext` `home` answer. */
let localHost: string | undefined;
/** Whether the host has answered; until then each collection asks again. */
let answered = false;
export function setReplayLocalHost(name: string | undefined): void {
  localHost = name;
  answered = name !== undefined;
}

/** Learns the host's name for the replays a collection is about to parse,
 *  waiting at most `timeoutMs`; a host that fails or is slow is asked again
 *  by the next collection. Null when there is nothing to wait for. */
export function learnReplayLocalHost(
  platform: Pick<PlatformAdapter, 'terminalContext'>,
  timeoutMs = REPLAY_HOST_TIMEOUT_MS,
): Promise<void> | null {
  if (answered || !platform.terminalContext) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answer = platform.terminalContext({ op: 'home' }).then((info) => {
    localHost = info.hostname;
    answered = true;
  }, () => {});
  const deadline = new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); });
  return Promise.race([answer, deadline]).finally(() => clearTimeout(timer));
}

/** What a `pty:replay` carries beside its bytes, from its PTY's owner
 *  (`replayExtras` in `lib/src/host/owner-pty.ts`). */
export interface ReplayExtras {
  shellNonce?: string;
  toolReports?: ToolEvent[];
  toolLaunch?: ToolLaunchCommand;
}

/**
 * One `pty:replay`, parsed where it lands. Replay arrives as raw buffered
 * output, the one stream its host does not parse for the renderer, so a
 * one-shot parser rebuilds the renderer's semantic state from it and strips
 * what xterm.js must not see; the visible text is returned. The Session's Tool
 * state is the reports its owner held for the last run (`toolReports`); the
 * output holds no OSC 367, which the owner took out before buffering it. Its reports
 * and responses are dropped: the host's own parse already fed its alerts and
 * answered (`docs/specs/terminal-escapes.md` → "Parsing location"). It still
 * takes the theme, because a *declined* colour query is not consumed and would
 * reach xterm.js instead, and answering is the owner's alone. `shellNonce`
 * comes with a replay whose shell had signed its boundaries, so the replay is
 * read signed throughout, its window's head included. `toolLaunch` is the
 * launch the owner holds, so a launch line naming it reads as its command, as
 * the owner read it live.
 */
export function parseReplay(id: string, data: string, { shellNonce, toolReports = [], toolLaunch }: ReplayExtras = {}): string {
  const parsed = new TerminalProtocolParser(themeColorProvider, localHost, shellNonce, true).process(data);
  forgetToolReports(id);
  recordToolEvents(id, toolReports);
  const events = parsed.events.map((event) => readToolLaunchLine(event, toolLaunch));
  applyTerminalSemanticEvents(id, collectTerminalSemanticEvents(events));
  return parsed.visibleData;
}
