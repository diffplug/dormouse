import type { ToolAnnounce, ToolChat, ToolDehydrate, ToolFile, ToolOpen, ToolState } from '@dor-tools/api/osc';
import { clearToolAnnounce, recordToolAnnounce } from './tool-announce-store';
import { recordToolChat } from './tool-chat-store';
import { recordToolDirty } from './tool-dirty-store';
import { recordToolFiles } from './tool-files-store';
import { dispatchToolOpens } from './tool-open-requests';
import { offerToolDehydrate } from './tool-reap-store';

/**
 * What a PTY owner tells the renderer of a Session's Tool, in stream order: the
 * OSC 367 messages its `ToolRunKeys` took, and each command start, the boundary
 * at which the previous run's reports retire.
 */
export type ToolEvent =
  | { kind: 'toolRunStart' }
  | { kind: 'toolAnnounce'; announce: ToolAnnounce }
  | { kind: 'toolState'; state: ToolState }
  | { kind: 'toolFiles'; files: readonly ToolFile[] }
  | { kind: 'toolChat'; chat: ToolChat | null }
  /** A request, not a report: acted on live, never held for a replay. */
  | { kind: 'toolOpen'; open: ToolOpen }
  /** A stopping Tool's restore payload: kept only during its reap
   *  (`docs/specs/dor-tool.md` -> Reaping). */
  | { kind: 'toolDehydrate'; dehydrate: ToolDehydrate };

/** Forget a Session's previous run's reports: its announcement, unsaved state, open files, and chat. */
export function forgetToolReports(id: string): void {
  clearToolAnnounce(id);
  recordToolDirty(id, null);
  recordToolFiles(id, []);
  recordToolChat(id, null);
}

/** Records a Session's Tool reports, in order: a start retires the previous
 *  run's reports, and a report after it belongs to the new run.
 *  A finish is not a save; only a start or an explicit report replaces the
 *  previous state. A replay records the reports its owner held this way. */
export function recordToolEvents(id: string, events: readonly ToolEvent[]): void {
  for (const event of events) {
    if (event.kind === 'toolAnnounce') recordToolAnnounce(id, event.announce);
    else if (event.kind === 'toolState') recordToolDirty(id, event.state.dirty);
    else if (event.kind === 'toolFiles') recordToolFiles(id, event.files);
    else if (event.kind === 'toolChat') recordToolChat(id, event.chat);
    else if (event.kind === 'toolRunStart') forgetToolReports(id);
  }
}

/** A PTY owner's live Tool events: recorded as a replay's are, then the
 *  `open` requests and `dehydrate` payloads only live events carry. */
export function applyLiveToolEvents(id: string, events: readonly ToolEvent[]): void {
  recordToolEvents(id, events);
  for (const event of events) if (event.kind === 'toolDehydrate') offerToolDehydrate(id, event.dehydrate);
  dispatchToolOpens(id, events);
}
