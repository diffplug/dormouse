import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import * as ptyManager from './pty-manager';
import type { AlertState } from '../../lib/src/lib/alert-manager';
import { browserPersistedPane, readPersistedSession, toPersistedAlertState, type PersistedAlertState, type PersistedSession } from '../../lib/src/lib/session-types';
import {
  captureAgentRecovery,
  DEFAULT_RECOVERY_WAIT_MS,
} from '../../lib/src/host/recovery-capture';
import { createRecoveryStore, type RecoveryStore } from '../../lib/src/host/recovery-store';
import { createProgramResume } from '../../lib/src/host/program-resume';
import { log } from './log';

const SESSION_STATE_KEY = 'dormouse.session';
const RECOVERY_KEY_STATE_KEY = 'dormouse.recoveryKey';

export function getSavedSessionState(context: vscode.ExtensionContext): PersistedSession | null {
  return readPersistedSession(context.workspaceState.get<unknown>(SESSION_STATE_KEY));
}

/**
 * Activation: delete a saved session no reader takes — another build's format,
 * or unreadable. It may carry a transcript (docs/specs/transport.md → "Retiring
 * the transcripts already on disk"), and the view that would overwrite it may
 * never open again.
 */
export async function discardUnreadableSessionState(context: vscode.ExtensionContext): Promise<void> {
  const raw = context.workspaceState.get<unknown>(SESSION_STATE_KEY);
  if (raw !== undefined && readPersistedSession(raw) === null) await context.workspaceState.update(SESSION_STATE_KEY, undefined);
}

export function saveSessionState(context: vscode.ExtensionContext, state: unknown): Thenable<void> {
  return context.workspaceState.update(SESSION_STATE_KEY, state);
}

function toPersistedAlert(alert: AlertState | undefined, fallback: PersistedAlertState | null | undefined): PersistedAlertState | null {
  const current = alert ?? fallback;
  return current ? toPersistedAlertState(current) : null;
}

/**
 * Merge current alert states into a session state object from the frontend.
 * Called on every periodic save so alert data is always current in workspaceState,
 * rather than relying on deactivate (which may not complete).
 */
export function mergeAlertStates(state: unknown, alertStates: Map<string, AlertState>): unknown {
  const parsed = readPersistedSession(state);
  if (!parsed) return state;
  return {
    ...parsed,
    panes: parsed.panes.map((pane) => pane.surfaceType === 'browser'
      ? pane
      : {
        ...pane,
        alert: toPersistedAlert(alertStates.get(pane.id), pane.alert),
      }),
  };
}

export async function refreshSavedSessionStateFromPtys(
  context: vscode.ExtensionContext,
  alertStates?: Map<string, AlertState>,
): Promise<void> {
  const saved = getSavedSessionState(context);
  if (!saved) {
    log.info('[session] refreshFromPtys: no saved session, skipping');
    return;
  }

  const ptys = ptyManager.getBufferedPtys();
  log.info(`[session] refreshFromPtys: ${saved.panes.length} saved panes, ${ptys.size} live PTYs`);

  const live = saved.panes.filter((pane) => pane.surfaceType !== 'browser' && pane.surfaceType !== 'tool' && ptys.has(pane.id)).map((pane) => pane.id);
  // One pty-host scan, bounded inside the shutdown step that runs this.
  const cwds = live.length ? await ptyManager.getCwds(live, 1000) : {};

  const panes = saved.panes.map((pane) => {
    if (pane.surfaceType === 'browser') {
      log.info(`[session] ${pane.id}: browser surface, skipping PTY refresh`);
      return browserPersistedPane(pane, toPersistedAlert(undefined, pane.alert));
    }

    const alert = toPersistedAlert(alertStates?.get(pane.id), pane.alert);

    // A Tool keeps the directory the host launched it in, wherever its shell is.
    if (!ptys.has(pane.id) || pane.surfaceType === 'tool') {
      log.info(`[session] ${pane.id}: keeping saved cwd=${pane.cwd}`);
      return { ...pane, alert };
    }

    const cwd = cwds[pane.id] ?? null;
    log.info(`[session] ${pane.id}: live PTY cwd=${cwd}`);

    return { ...pane, cwd: cwd ?? pane.cwd, alert };
  });

  await saveSessionState(context, {
    ...saved,
    panes,
  });
  log.info(`[session] refreshFromPtys: saved ${panes.length} panes`);
}

/**
 * This activation's recovery record, in extension storage.
 *
 * A plain file, written synchronously — NOT `workspaceState`.
 * `workspaceState.update()` hands the value to VS Code's storage service, which
 * batches its SQLite flush on its own schedule. By the time `deactivate()` runs
 * that service is already tearing down, so the write never reaches disk however
 * early it is issued: measured on a real machine, detection completed at +276ms
 * and the record still never appeared. A synchronous `writeFileSync` is durable
 * the instant it returns and needs no budget at all.
 *
 * The store itself is the Tauri sidecar's (`lib/src/host/recovery-store.ts`) —
 * one record format, one destructive read, one set of file modes for both hosts.
 * Created once per activation, because the remainder of a claimed record lives in
 * it: `captureAgentRecoveryCommands` interrupts every live PTY, and those panes
 * are spread across the Dormouse view and any number of editor panels, each
 * restoring its own pane ids from its own saved state.
 */
let store: RecoveryStore | null = null;

/**
 * Each spawn's `OSC7577_TOKEN`, and the agent command its reports name, kept in
 * this activation's record as it changes (docs/compatible-agents.md -> "Program
 * resume reports"). No PTY spawns before activation creates the store.
 */
export const programResume = createProgramResume({
  onChange: (id, command) => store?.report(id, command),
  log: { info: (message) => log.info(message) },
});
function recoveryStore(context: vscode.ExtensionContext): RecoveryStore {
  store ??= createRecoveryStore(
    recoveryDirectory(context),
    { log: { info: (message) => log.info(message), error: (message) => log.error(message) } },
  );
  return store;
}

/**
 * Create this activation's recovery store now, at activation: a folder-less
 * window's directory key is written to `workspaceState` here, while that write
 * can still reach disk, never first in `deactivate()`.
 */
export function initRecoveryStore(context: vscode.ExtensionContext): void {
  recoveryStore(context);
}

/**
 * The directory of this window's recovery record. The store assumes one host
 * process per directory, so a window with no folder, which has no `storageUri`
 * and would otherwise share `globalStorageUri` with every other such window,
 * gets a subdirectory named by a key kept in its own `workspaceState`.
 */
export function recoveryDirectory(context: vscode.ExtensionContext): string | undefined {
  if (context.storageUri) return context.storageUri.fsPath;
  if (!context.globalStorageUri) return undefined;
  const saved = context.workspaceState.get<unknown>(RECOVERY_KEY_STATE_KEY);
  // Only a key this module wrote ever names a directory.
  let key = typeof saved === 'string' && /^[0-9a-f-]{36}$/.test(saved) ? saved : null;
  if (!key) {
    key = randomUUID();
    void context.workspaceState.update(RECOVERY_KEY_STATE_KEY, key);
  }
  return path.join(context.globalStorageUri.fsPath, 'recovery', key);
}

/**
 * Interrupt the live PTYs, then record each pane's agent resume invocation.
 *
 * The only writer of recovery state (docs/specs/vscode.md -> "Capturing agent
 * recovery"). Both halves are shared with the Tauri sidecar — the press-wait-press
 * machine and the record store — so what stays here is which PTYs the extension
 * host offers them.
 *
 * Two properties earn their complexity:
 *
 * 1. **Runs first in `deactivate()`.** The extension host is killed on a budget
 *    that has never once been generous enough to reach `[deactivate] done`, so
 *    the one step whose data cannot be reconstructed goes before the ones whose
 *    data can (cwd re-reads, alert merges).
 * 2. **Writes its own file, not the session blob**, which a later
 *    `flushAllSessions` overwrites with the webview's copy. A separate record
 *    makes the write order stop mattering.
 *
 * The scrollback the capture reads never leaves it — only the detected
 * invocation is stored, so no transcript reaches persisted state.
 */
export async function captureAgentRecoveryCommands(
  context: vscode.ExtensionContext,
  silenceRun: (id: string) => void,
  maxWaitMs = DEFAULT_RECOVERY_WAIT_MS,
): Promise<void> {
  const recovery = recoveryStore(context);
  // The store logs the reason; nothing here can persist without a directory.
  if (!recovery.persistent) return;
  recovery.beginCapture();

  await captureAgentRecovery({
    liveIds: ptyManager.liveIds,
    resize: (id, cols, rows) => ptyManager.resize(id, cols, rows),
    interrupt: (ids) => ptyManager.interrupt(ids),
    silenceRun,
    receivedChars: (id) => ptyManager.getScrollbackReceived(id),
    outputSince: (id, mark) => ptyManager.getScrollbackSince(id, mark),
    onCommand: (id, command) => recovery.record(id, command),
    reported: (id) => programResume.command(id),
    log: { info: (message) => log.info(message), error: (message) => log.error(message) },
  }, { maxWaitMs });
  // Nothing to write here: the store persisted every command as it was found.
}

/**
 * Claim the recovery commands belonging to `paneIds` — `surfaceId -> invocation`
 * for the boot payload of one cold-starting webview.
 *
 * Exactly-once holds on two levels, both the store's: the file is read and
 * unlinked on the first call of an activation, and each entry leaves the
 * remainder as it is claimed, so a view that is disposed and re-resolved (moving
 * the panel container, say) restores without re-running the agent.
 *
 * The result never joins the persisted session — it rides its own boot global, so
 * the webview has nothing to write back and no save/restore cycle can resurrect it
 * (docs/compatible-agents.md -> "Cold restore").
 */
export function takeRecoveryCommands(
  context: vscode.ExtensionContext,
  paneIds: Iterable<string>,
): Record<string, string> {
  return recoveryStore(context).take(paneIds);
}
