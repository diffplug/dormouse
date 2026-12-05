import { type PointerEvent as ReactPointerEvent } from 'react';
import { TOOL_DIRTY_LABEL, ToolDirtyIndicator } from './ToolDirtyIndicator';
import { clsx } from 'clsx';
import { SpeakerHighIcon } from '@phosphor-icons/react';
import type { AlertSpeechState, SessionStatus } from '../lib/terminal-registry';
import type { BrowserDisplayMode } from './wall/agent-browser-screen';
import { BROWSER_DISPLAY_LABEL, BrowserDisplayIcon } from './wall/BrowserDisplayIcon';
import { useTodoPillContent } from './TodoPillBody';
import type { AlertEpisode } from '../lib/alert-episode';
import type { BlockedKind, ProgramPhase } from '../lib/program-status';
import { programPhaseLabel, ProgramStatusSlot } from './ProgramStatusSlot';
import { ALERT_RING_LABEL, AlertRingInset, alarmPulseClass, alertRingRow, useAlertRingBurst } from './alert-ring';
import {
  ALERT_SPEECH_TRACKING_CLASS,
  DOOR_TAB_CLASS,
  PREVIEW_LABEL_CLASS,
  TERMINAL_TOP_RADIUS_CLASS,
  TODO_PILL_TRACKING_CLASS,
} from './design';

export interface DoorProps {
  doorId?: string;
  title: string;
  /** A browser Surface's display identity (`DESIGN.md` -> Doors). Door draws
   *  the glyph pair and names it, so the visible and
   *  accessible meanings cannot drift apart. */
  browserDisplay?: BrowserDisplayMode;
  /** A browser's tab count, shown beside its display glyphs from two tabs. */
  tabCount?: number;
  /** Set only for a Tool whose last report says it has unsaved changes. */
  toolDirty?: boolean;
  /** The Workspace's preview slot (`docs/specs/dor-tool.md` -> Preview slot). */
  preview?: boolean;
  status?: SessionStatus;
  todo?: boolean;
  speechState?: AlertSpeechState;
  phase?: ProgramPhase;
  /** The blocked record's kind, which names a `blocked` phase. */
  blockedKind?: BlockedKind | null;
  /** `ActivityState.episode` — the Session's unresolved summons, retained during
   *  pauses. A new one replays the alarm ring's arrival burst. */
  episode: AlertEpisode | null;
  onClick?: () => void;
  /** When provided, a primary-button press reports its start point and the Wall begins
   *  an (inactive) LathHost drag — LathHost owns the threshold, click suppression, and
   *  hit-testing from there. A sub-threshold press-release still fires `onClick`
   *  (reattach). Absent → Door stays click-only. */
  onDragPress?: (press: { clientX: number; clientY: number }) => void;
}

/**
 * A minimized Surface on the baseboard. The outer element carries the Door's
 * identity, geometry, and palette — it is what the selection ring and the
 * baseboard's fitting pass measure. Its button reattaches and starts the drag.
 */
export function Door({
  doorId,
  title,
  browserDisplay,
  tabCount,
  toolDirty = false,
  preview = false,
  status = 'IDLE',
  todo = false,
  speechState,
  phase = null,
  blockedKind = null,
  episode,
  onClick,
  onDragPress,
}: DoorProps) {
  const row = alertRingRow(status, speechState);
  const burst = useAlertRingBurst(row, episode);
  const todoPill = useTodoPillContent(todo, phase === 'blocked');
  const speaking = row === 'speaking';
  const spoken = row === 'spoken';
  // Unlabelled or `SPOKEN`, the alarm edge is one inset ring; only the unlabelled
  // row moves, and the burst rides that same element.
  const insetRing = row === 'ringing' || spoken;
  const detail = browserDisplay ? BROWSER_DISPLAY_LABEL[browserDisplay] : undefined;
  const tabs = tabCount !== undefined && tabCount >= 2 ? tabCount : undefined;
  const extras = [
    preview && 'Preview',
    detail,
    tabs && `${tabs} tabs`,
    phase && programPhaseLabel(phase, blockedKind),
    row ? ALERT_RING_LABEL[row].door : undefined,
    toolDirty && TOOL_DIRTY_LABEL,
  ].filter(Boolean);
  const nameParts = [title, ...extras];

  const onPointerDown = onDragPress
    ? (e: ReactPointerEvent<HTMLDivElement>): void => {
        if (e.button !== 0) return;
        onDragPress({ clientX: e.clientX, clientY: e.clientY });
      }
    : undefined;

  return (
    <div
      data-door-id={doorId}
      role="group"
      className={clsx(
        DOOR_TAB_CLASS,
        speaking
          ? clsx('bg-alarm-vs-door text-door-bg', alarmPulseClass(false))
          : 'bg-door-bg text-door-fg',
      )}
      onPointerDown={onPointerDown}
      title={nameParts.join(' — ')}
      aria-label={extras.length ? nameParts.join(', ') : undefined}
      data-alert-ring-state={row ?? undefined}
      // Never key this element: Baseboard caches it by `data-door-id` in a
      // layout effect that re-runs only on item/window changes, so replacing it
      // leaves the fitting pass measuring a detached node. Anything that must
      // remount per episode goes on the alarm ring below.
    >
      <button
        type="button"
        className={clsx(
          'flex h-full min-w-0 flex-1 items-center gap-2 overflow-hidden pl-2.5 pr-2.5',
        )}
        onClick={onClick}
      >
        <ToolDirtyIndicator dirty={toolDirty} />
        {browserDisplay && <BrowserDisplayIcon mode={browserDisplay} size={12} />}
        {tabs && <span aria-hidden="true" data-door-tab-count className="shrink-0 text-xs tabular-nums">{tabs}</span>}
        {/* Centered, as the button's own text-align centered the title before it
            gained a status slot: a short title in a min-width Door sits mid-Door. */}
        <span className="flex min-w-0 flex-1 items-center justify-center gap-1">
          <span className={clsx('min-w-0 truncate', preview && PREVIEW_LABEL_CLASS)}>{title}</span>
          <ProgramStatusSlot phase={phase} kind={blockedKind} />
        </span>
        {/* `spoken` is unbounded (it lasts until the ring clears), so it joins
            the badge cluster instead of replacing it — see docs/specs/alert.md → Door. */}
        {speaking ? (
          <span className={clsx('flex shrink-0 items-center gap-1 text-xs font-bold', ALERT_SPEECH_TRACKING_CLASS)}>
            <SpeakerHighIcon size={13} weight="fill" />
            <span>SPEAKING</span>
          </span>
        ) : (spoken || todoPill.visible) && (
          <span className="flex shrink-0 items-center gap-1.5">
            {spoken && (
              <SpeakerHighIcon size={12} weight="fill" className="text-alarm-vs-door" />
            )}
            {todoPill.visible && (
              <span
                className={`todo-pill-shell text-xs font-semibold ${TODO_PILL_TRACKING_CLASS}`}
                data-flourishing={todoPill.flourishing ? 'true' : 'false'}
              >
                {todoPill.body}
              </span>
            )}
          </span>
        )}
      </button>
      {insetRing && <AlertRingInset ground="door" burst={burst} className={TERMINAL_TOP_RADIUS_CLASS} />}
    </div>
  );
}
