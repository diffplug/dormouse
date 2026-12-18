import { isWorkspaceTransferPending } from '../../lib/window-session-aggregator';
import type { ReopenResponse } from 'dor/commands/types';
import { getPlatform } from '../../lib/platform';
import { newestReopenClosedAt, peekReopenRecord, popReopenRecord, pushReopenRecord, type ReopenRecord, type SurfaceReopenRecord } from '../../lib/reopen-stack';
import { withFreshSurfaceIds } from '../../lib/session-remap';
import { getPendingKills, pendingKillKey, restorePendingKill } from '../../lib/pending-kills';
import { restoreSession } from '../../lib/session-restore';
import { createWorkspace, generateWorkspaceId, getActiveWorkspaceId, moveWorkspace, setActiveWorkspace } from '../../lib/workspace-store';
import type { DorControlRequest } from './use-dor-control';
import { wallBootFromResult } from './wall-types';
import { getWallHandle, wallHandleOwning, type WallHandle } from './wall-handles';
import { getAgentBrowserScreenController } from './agent-browser-screen';
import { mountingRefusal } from './dor-control-shared';
import { setWorkspaceBootPlan } from './workspace-boot-plans';

/**
 * The Reopen verb (`docs/specs/reopen.md`): `⌘⇧T`, command-mode `u`, and
 * `dor reopen` all land here, taking the newest record this Window holds.
 */

export const NOTHING_TO_REOPEN = 'Nothing to reopen';

/** This Window's Reopen in flight: each waits for the one before it, so
 *  overlapping calls never choose their candidates across the same host answer. */
let reopenChain: Promise<unknown> = Promise.resolve();

/**
 * Reopen the newest record: this Window's own, or a closed window the host
 * holds, whichever closed last; null when there is nothing. A gesture brings
 * what it reopened into view and answers an empty stack with a brief notice;
 * `dor reopen` stays focus-neutral and reads the answer instead.
 */
export function reopenClosed(options: { gesture: boolean }): Promise<ReopenResponse | null> {
  const run = reopenChain.then(() => reopenNewest(options));
  reopenChain = run.catch(() => {});
  return run;
}

async function reopenNewest({ gesture }: { gesture: boolean }): Promise<ReopenResponse | null> {
  // A pending kill that refused stays pending, asked once per Reopen.
  const refused = new Set<string>();
  for (;;) {
    const recordAt = newestReopenClosedAt() ?? 0;
    // Compare the host's windows with each candidate, including after a pending
    // aux terminal refuses: skipping it must also lower the host's cutoff.
    for (const kill of getPendingKills()) {
      if (kill.startedAt < recordAt) break;
      const key = pendingKillKey(kill.kind, kill.id);
      if (refused.has(key)) continue;
      if (await reopenWindowAfter(kill.startedAt)) return { status: 'reopened', kind: 'window' };
      if (!restorePendingKill(key, gesture)) {
        refused.add(key);
        continue;
      }
      // An aux terminal comes back on its parent, the Surface a caller can name.
      return kill.kind === 'workspace'
        ? { status: 'reopened', kind: 'workspace', workspaceId: kill.id }
        : { status: 'reopened', kind: 'surface', surfaceId: kill.surfaceId ?? kill.id };
    }
    // A tab goes with its Surface, whose own record holds its tabs. Judged
    // only once it is the next candidate: a newer pending kill may be the
    // Surface itself, which comes back first.
    const next = peekReopenRecord();
    if (next?.kind !== 'tab' || tabTarget(next.surfaceId)) break;
    popReopenRecord();
  }
  if (await reopenWindowAfter(newestReopenClosedAt() ?? 0)) return { status: 'reopened', kind: 'window' };
  const record = popReopenRecord();
  if (!record) {
    if (gesture) getWallHandle(getActiveWorkspaceId())?.showNotice(NOTHING_TO_REOPEN);
    return null;
  }
  if (record.kind === 'tab') {
    // Its Surface may have gone while the host answered.
    const target = tabTarget(record.surfaceId);
    if (!target || refuseTransferring(target.handle, record, gesture)) return null;
    target.open(record.url);
    if (gesture) {
      setActiveWorkspace(target.handle.workspaceId);
      target.handle.focusSurface(record.surfaceId, true);
    }
    return { status: 'reopened', kind: 'tab', surfaceId: record.surfaceId };
  }
  if (record.kind !== 'workspace') return reopenSurface(record, gesture);

  // Cold restore in the original strip slot with fresh Surface ids.
  const { name, nameIsAuto, session } = record.workspace;
  const [savedSession] = await withFreshSurfaceIds([session]);
  const id = generateWorkspaceId();
  const restored = restoreSession(getPlatform(), { savedSession });
  // Parked before the Workspace exists: its Wall mounts from this plan.
  setWorkspaceBootPlan(id, restored ? wallBootFromResult(restored) : {});
  createWorkspace({ id, name, nameIsAuto, activate: gesture, alertDelivery: session.alertDelivery });
  moveWorkspace(id, record.index);
  return { status: 'reopened', kind: 'workspace', workspaceId: id };
}

/** Where a closed tab of `surfaceId` reopens: the Surface, while a Wall here
 *  holds it and its renderer opens tabs; else null. */
function tabTarget(surfaceId: string): { handle: WallHandle; open(url: string): void } | null {
  const handle = wallHandleOwning(surfaceId);
  const open = getAgentBrowserScreenController(surfaceId)?.tabs?.open;
  return handle && open ? { handle, open } : null;
}

/** A host that cannot answer leaves this Window's own candidates to answer. */
async function reopenWindowAfter(closedAt: number): Promise<boolean> {
  return await getPlatform().reopenClosedWindow?.(closedAt).catch((error: unknown) => {
    console.warn('[reopen] the host could not reopen a closed window', error);
    return false;
  }) ?? false;
}

function reopenSurface(record: SurfaceReopenRecord, gesture: boolean): ReopenResponse | null {
  // A Surface whose Workspace has closed reopens in the active one.
  const handle = getWallHandle(record.workspaceId) ?? getWallHandle(getActiveWorkspaceId());
  if (!handle) {
    // Nothing mounted to take it: keep the record for the next attempt, and
    // say why rather than that there is nothing to reopen.
    pushReopenRecord(record);
    if (gesture) return null;
    throw new Error(mountingRefusal(getActiveWorkspaceId()));
  }
  if (refuseTransferring(handle, record, gesture)) return null;
  if (gesture) setActiveWorkspace(handle.workspaceId);
  const id = handle.reopenSurface(record, gesture);
  return { status: 'reopened', kind: 'surface', surfaceId: id };
}

/** A Workspace mid-transfer takes nothing: keep the record, and refuse a
 *  gesture with a notice (true) or `dor reopen` with an error. */
function refuseTransferring(handle: WallHandle, record: ReopenRecord, gesture: boolean): boolean {
  if (!isWorkspaceTransferPending(handle.workspaceId)) return false;
  pushReopenRecord(record);
  if (!gesture) throw new Error('Workspace is transferring');
  handle.showNotice('Workspace is transferring');
  return true;
}

/** `dor reopen` (`window.reopen`): focus-neutral, and an empty stack refuses. */
export async function handleReopenControl(detail: DorControlRequest): Promise<void> {
  const result = await reopenClosed({ gesture: false });
  detail.respond(result ? { ok: true, result } : { ok: false, error: NOTHING_TO_REOPEN });
}
