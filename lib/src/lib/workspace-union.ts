import type { ProgramPhase } from './program-status';
import type { ActivityState } from './session-activity-store';

/**
 * A Workspace's display-only **union status** over its member Surfaces'
 * Activity (`docs/specs/glossary.md`, `docs/specs/alert.md`). Derived; it never
 * enters the Activity state machine and never fires a ring.
 */
export interface WorkspaceUnion {
  /** Any member terminal Session is `ALERT_RINGING`. Browser Surfaces never ring. */
  ringing: boolean;
  /** Any member Surface (terminal or browser) has `todo === true`. */
  todo: boolean;
  /** `blocked` if any member is, else `working` if any member is, else null. */
  phase: ProgramPhase;
  /** Number of member Surfaces owing attention (ringing, todo, or blocked); each counts once. */
  count: number;
  /** When this Workspace started ringing: the earliest ringing member's episode
   *  start, or `null` when none rings. The union's own summons, not a member's. */
  ringingSince: number | null;
}

/**
 * Project the union over a Workspace's member Surfaces. `surfaceIds` are the
 * Workspace's panes + doors; `activity` is `getActivitySnapshot()`. Surfaces
 * with no activity entry contribute nothing. A Surface that is ringing, TODO,
 * and blocked at once is counted once.
 */
export function computeWorkspaceUnion(
  surfaceIds: Iterable<string>,
  activity: Map<string, ActivityState>,
): WorkspaceUnion {
  let ringing = false;
  let todo = false;
  let phase: ProgramPhase = null;
  let count = 0;
  let ringingSince: number | null = null;
  for (const id of surfaceIds) {
    const state = activity.get(id);
    if (!state) continue;
    const isRinging = state.status === 'ALERT_RINGING';
    const isTodo = state.todo === true;
    if (isRinging) ringing = true;
    if (isTodo) todo = true;
    const isBlocked = state.phase === 'blocked';
    if (isBlocked) phase = 'blocked';
    else if (state.phase === 'working' && phase === null) phase = 'working';
    if (isRinging || isTodo || isBlocked) count += 1;
    // The earliest start, so a second Session joining an already-ringing
    // Workspace does not restart the tab's arrival burst.
    if (isRinging && state.episode && (ringingSince === null || state.episode.startedAt < ringingSince)) {
      ringingSince = state.episode.startedAt;
    }
  }
  return { ringing, todo, phase, count, ringingSince };
}

/** What a Workspace tab's control enters: its TODO pill `todo`, its blocked
 *  mark `blocked`. */
export type NextMemberKind = 'todo' | 'blocked';

/**
 * The member a Workspace tab's TODO pill enters next: another blocked member
 * first, else one with `todo === true`, else `current` if it is blocked — the
 * first after `current` in `order`, wrapping; from the start when `current` is
 * null or not a member; null when no member is either. Skipping a blocked
 * `current` keeps the pill moving, since entering a blocked member clears
 * nothing. `order` is the Wall's member order (`WallHandle.surfaceIds`). Reads
 * only — it never touches a TODO. With `blocked`, the blocked mark's: only
 * a blocked member, `current` last.
 */
export function nextTodoMember(
  order: readonly string[],
  current: string | null,
  activity: Map<string, ActivityState>,
  kind: NextMemberKind = 'todo',
): string | null {
  const start = current === null ? -1 : order.indexOf(current);
  const next = (wanted: (state: ActivityState) => boolean, steps = order.length): string | null => {
    for (let step = 1; step <= steps; step++) {
      const id = order[(start + step) % order.length];
      const state = activity.get(id);
      if (state && wanted(state)) return id;
    }
    return null;
  };
  const blocked = (state: ActivityState) => state.phase === 'blocked';
  if (kind === 'blocked') return next(blocked);
  return next(blocked, start === -1 ? order.length : order.length - 1)
    ?? next((state) => state.todo === true)
    ?? next(blocked);
}
