import { clearToolDirty, recordToolDirty } from 'dormouse-lib/lib/tool-dirty-store';
import { recordToolFiles } from 'dormouse-lib/lib/tool-files-store';
import { UNSAVED_TOOL_MOVE_REFUSAL } from 'dormouse-lib/lib/tool-editor';
import { dismissWorkspaceUi } from 'dormouse-lib/lib/workspace-ui-store';
import { restoreToolParams } from 'dormouse-lib/components/wall/tool-transfer';
import { recordToolAnnounce } from 'dormouse-lib/lib/tool-announce-store';
import { invoke } from "@tauri-apps/api/core";
import { clearTerminalActivity, flushTerminal, releaseSession } from "dormouse-lib/lib/terminal-registry";
import { forgetAux } from "dormouse-lib/lib/aux-terminal";
import { applyTerminalSemanticEvents } from "dormouse-lib/lib/terminal-state-store";
import { collectLivePtys, resumeOrRestoreFrom } from "dormouse-lib/lib/reconnect";
import { REPLAY_MODE_RESET, writeReplay } from "dormouse-lib/lib/terminal-report-filter";
import { restoreTransferredTerminalState, removeTerminalPaneState } from "dormouse-lib/lib/terminal-state-store";
import { registry as terminalRegistry } from "dormouse-lib/lib/terminal-store";
import { getWallHandle } from "dormouse-lib/components/wall/wall-handles";
import { workspaceMoveRefusal } from "dormouse-lib/components/wall/workspace-lifecycle";
import { collapseWorkspace } from "dormouse-lib/components/workspace-motion";
import { forgetWorkspaceBootPlan, setWorkspaceBootPlan } from "dormouse-lib/components/wall/workspace-boot-plans";
import { wallBootFromResult, type WallBootPlans } from "dormouse-lib/components/wall/wall-types";
import {
  captureTransferContent,
  type PreparedWorkspaceTransfer,
  type WorkspaceTransferContent,
  type WorkspaceTransferPayload,
} from "dormouse-lib/components/wall/workspace-transfer";
import {
  clearWorkspaceTransferring,
  forgetWorkspaceSession,
  isWorkspaceTransferPending,
  markWorkspaceTransferring,
  publishWorkspaceSession,
  setWorkspaceTransferPending,
} from "dormouse-lib/lib/window-session-aggregator";
import {
  closeWorkspace,
  createWorkspace,
  getWorkspacesSnapshot,
  moveWorkspace,
} from "dormouse-lib/lib/workspace-store";
import type { PlatformAdapter, PtyInfo, PtyReplayDetail } from "dormouse-lib/lib/platform/types";
import type { TerminalGrid } from "dormouse-lib/lib/terminal-transfer";
import { metaFromRecord, PERSISTED_WINDOW_VERSION, workspaceRecord, type WorkspaceId } from "dormouse-lib/lib/session-types";
import { installWindowPersistence } from "./window-restore";
import { currentWindowLabel, listenToWindow } from "./window-label";
import { setOtherWindowWorkspaces, type OtherWindowWorkspaces } from "dormouse-lib/lib/other-window-workspaces";
import { adoptSurfaceArrival } from "dormouse-lib/components/wall/surface-move";
import type { SurfaceArrival } from "dormouse-lib/lib/platform/types";
import { workspaceDropTarget } from "./workspace-tabs";

/**
 * Moving a Workspace between Windows (`docs/specs/standalone.md` → "Transfer",
 * "Tear-out" and "Arrival queue"). Both halves live here, because they are one
 * protocol, and the whole of it is **one transaction keyed by `workspaceId`**:
 * Rust holds an arrival record from the source's invoke until the target adopts
 * the Workspace or dies, and every step below either settles that record or
 * waits on it.
 *
 * - **Source**: build the payload, hand it to Rust, and mark the Workspace
 *   *transferring* — still mounted, still holding its Sessions, but in no
 *   snapshot this Window writes. It commits on `workspace-departed` and puts
 *   itself back on `workspace-arrival-failed`.
 * - **Target**: drain the arrivals, arm a collector, ask Rust for *that
 *   arrival's* PTYs, mount the Workspace, and call `adopt_done` — which is what
 *   releases the source.
 *
 * Rust reassigns ownership *synchronously* when the source invokes, but the
 * source keeps consuming each PTY until the sidecar's `marked` line for it
 * passes; it then serializes what it holds and hands that over as the
 * arrival's *content*, and Rust suppresses the PTY until the target's replay of
 * everything after the mark has been emitted — so between the two halves no
 * byte is painted twice and none is lost, and the target rebuilds the whole
 * buffer rather than the sidecar's bounded tail.
 */

/** Wire the payload up as one drop point, so both invokes carry the same shape. */
interface MovePayload extends WorkspaceTransferPayload, Partial<WorkspaceTransferContent> {
  /** Where the pointer released, in the target window's logical client space.
   *  The target turns it into a strip index; it alone knows its own tabs. */
  at?: { x: number; y: number };
  /** The strip slot the caller named outright (`dor workspace move --index`);
   *  wins over `at`. A drag never sends one, and a tear-out has no use for
   *  one: its window has one tab. */
  index?: number;
  /** Where the dragged tab should sit inside the new window, so it lands under
   *  the cursor. Rust turns it into the window's position, because only Rust
   *  knows where the cursor is on the screen. */
  grab?: { x: number; y: number };
  /** The one Surface this Workspace carries into another of the target's
   *  Workspaces (`requestSurfaceMoveToWindow`): moved on once adopted. */
  surfaceArrival?: SurfaceArrival;
}

/**
 * A replay is a whole 200k-char buffer per PTY crossing the sidecar's stdio, so
 * give an arrival more room than boot's 500 ms before giving up on one.
 */
const ARRIVAL_TIMEOUT_MS = 3000;

// --- Source ------------------------------------------------------------------

/** How a hand-off ended: the target adopted the Workspace, or it came back. */
export type MoveOutcome = { moved: true } | { moved: false; reason: string };

interface InFlightMove {
  prepared: PreparedWorkspaceTransfer;
  /** Releases the pending guard and settles the caller's promise:
   *  `handleDeparted` with `moved`, `handleArrivalFailed` with the host's reason. */
  settle: (outcome: MoveOutcome) => void;
}

/**
 * Workspaces this Window has handed over and not yet released, by id.
 *
 * **Nothing is released at the invoke.** The target can refuse the arrival, or
 * close before it takes it, and Rust hands the shells straight back — so the
 * Wall stays mounted, and the only thing that changed here is that the
 * Workspace is in no snapshot (`markWorkspaceTransferring`).
 */
const inFlight = new Map<WorkspaceId, InFlightMove>();

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * The one way into a move. **The pending guard spans the whole transaction**:
 * set before the CWD probe awaits, so a close is already refused while it runs,
 * and released by whatever ends it — a failed preparation, a refused invoke, or
 * the in-flight `settle`. Never released when `handOff` returns: a hand-back can
 * settle while it still awaits the invoke's reply or the marks, and a later
 * release would drop the guard of the next move.
 */
async function startMove(
  workspaceId: WorkspaceId,
  command: string,
  args: (payload: WorkspaceTransferPayload) => Record<string, unknown>,
  discardedEditors: readonly string[],
): Promise<MoveOutcome> {
  if (isWorkspaceTransferPending(workspaceId)) return { moved: false, reason: "Workspace is already in flight" };
  const unmovable = workspaceMoveRefusal(workspaceId);
  if (unmovable) return { moved: false, reason: unmovable };
  const handle = getWallHandle(workspaceId);
  if (!handle) return { moved: false, reason: `no mounted Wall for '${workspaceId}'` };
  const hasUnsaved = () => handle.dirtyToolIds().some(id => !discardedEditors.includes(id));
  if (hasUnsaved()) return { moved: false, reason: UNSAVED_TOOL_MOVE_REFUSAL };
  setWorkspaceTransferPending(workspaceId, true);
  let prepared: PreparedWorkspaceTransfer;
  try {
    prepared = await handle.prepareWorkspaceTransfer();
    // Preparation awaits CWD probes; an editor can become dirty during them.
    if (hasUnsaved()) {
      setWorkspaceTransferPending(workspaceId, false);
      return { moved: false, reason: UNSAVED_TOOL_MOVE_REFUSAL };
    }
  } catch (error) {
    setWorkspaceTransferPending(workspaceId, false);
    return { moved: false, reason: reasonOf(error) };
  }
  return handOff(prepared, command, args(prepared.payload));
}

/**
 * Hand the prepared Workspace to Rust and mark it transferring **only on
 * success**, then wait for the transaction to settle: **`moved` means the
 * target adopted it** (`workspace-departed`), and a hand-back
 * (`workspace-arrival-failed`) is the reason Rust gave. The host accepting the
 * invoke is not a move: the target can still close mid-transfer, or the
 * watchdog can hand the Workspace back, and a caller told `moved` then would
 * read one that never happened (`dor workspace move`).
 *
 * A rejected invoke is an ordinary state — the target window can close between
 * the drag's last probe and the drop — and Rust hands the PTYs back to this
 * window before it returns the error, so this Window is left exactly as it was.
 */
async function handOff(
  prepared: PreparedWorkspaceTransfer,
  command: string,
  args: Record<string, unknown>,
): Promise<MoveOutcome> {
  const { workspaceId, terminalIds } = prepared.payload;
  // Armed before the invoke: Rust asks the sidecar to stamp the marks inside
  // `begin_arrival`, so a `marked` line can arrive ahead of the invoke's reply.
  const pendingMarks = marksFor(terminalIds, `mark-${workspaceId}`);
  const outcome = new Promise<MoveOutcome>((resolve) => inFlight.set(workspaceId, {
    prepared,
    settle: (result) => {
      setWorkspaceTransferPending(workspaceId, false);
      resolve(result);
    },
  }));
  try {
    await invoke(command, args);
  } catch (err) {
    if (inFlight.get(workspaceId)?.prepared === prepared) {
      inFlight.delete(workspaceId);
      setWorkspaceTransferPending(workspaceId, false); // else `settle` already did
    }
    console.warn(`[workspace-move] ${command} refused; the Workspace stays here`, err);
    return { moved: false, reason: reasonOf(err) }; // `pendingMarks` unsubscribes itself at the timeout
  }
  if (inFlight.get(workspaceId)?.prepared !== prepared) return outcome; // handed back before invoke replied

  markWorkspaceTransferring(workspaceId);
  // The second half: once every terminal's mark has passed this window, what it
  // holds is exactly the bytes before the mark. Serialized here, attached to the
  // arrival by Rust, and only then drained by the target.
  try {
    const marks = await pendingMarks;
    if (inFlight.get(workspaceId)?.prepared === prepared) { // else handed back while we waited: nothing to send
      const content = await captureTransferContent(terminalIds, marks);
      if (prepared.tools) content.tools = prepared.tools;
      if (inFlight.get(workspaceId)?.prepared === prepared) { // else handed back while serializing
        try {
          await invoke("transfer_workspace_content", { workspaceId, content });
        } catch (err) {
          // The arrival is gone (the target closed, or the watchdog handed it back);
          // `workspace-arrival-failed` has put, or will put, this Window back.
          console.warn("[workspace-move] transfer_workspace_content refused", err);
        }
      }
    }
  } catch (err) {
    // Rust already owns the transaction. Its ARRIVAL_MAX watchdog hands back
    // an arrival with no content; keep the guard until that event restores
    // routing and replay together. Clearing it locally would permit another
    // move while this one still owns PTYs.
    console.warn("[workspace-move] content capture failed; awaiting host hand-back", err);
  }
  return outcome;
}

/** The host stamps marks well inside this; past it, an unmarked id is
 *  serialized anyway and replayed whole, which at worst repeats its tail. */
const MARK_TIMEOUT_MS = 2000;

/** The platform this window moves through; set by `initWorkspaceMoves`. */
let movePlatform: PlatformAdapter | null = null;

/** Wait for the sidecar's `marked` line for each id, in stream order behind
 *  every byte this window was sent before it. */
function marksFor(ids: readonly string[], requestId: string): Promise<Map<string, number>> {
  const marks = new Map<string, number>();
  const wanted = new Set(ids);
  if (wanted.size === 0 || !movePlatform?.onPtyMarked) return Promise.resolve(marks);
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(marks);
    };
    const unsubscribe = movePlatform!.onPtyMarked!((detail) => {
      if (detail.requestId !== requestId || !wanted.has(detail.id)) return;
      marks.set(detail.id, detail.mark);
      if (marks.size === wanted.size) finish();
    });
    const timer = setTimeout(finish, MARK_TIMEOUT_MS);
  });
}

/** Hand this Workspace to a window that already exists. `at` is where the
 *  pointer released in the target's strip, `index` a slot named outright (`dor
 *  workspace move --index`), which wins; with neither the target appends.
 *  Resolves once the target has adopted it, or handed it back. */
export async function transferWorkspaceTo(
  workspaceId: WorkspaceId,
  to: string,
  at?: { x: number; y: number },
  index?: number,
  discardedEditors: readonly string[] = [],
  surfaceArrival?: SurfaceArrival,
): Promise<MoveOutcome> {
  return startMove(workspaceId, "transfer_workspace", (payload) => ({
    to,
    payload: {
      ...payload,
      ...(at ? { at } : {}),
      ...(index === undefined ? {} : { index }),
      ...(surfaceArrival ? { surfaceArrival } : {}),
    } satisfies MovePayload,
  }), discardedEditors);
}

/** Tear this Workspace out into a new window under the cursor. Resolves once
 *  the new window has adopted it, or handed it back. */
export async function tearOutWorkspace(
  workspaceId: WorkspaceId,
  grab: { x: number; y: number },
  discardedEditors: readonly string[] = [],
): Promise<MoveOutcome> {
  return startMove(workspaceId, "open_workspace_window", (payload) => ({
    payload: { ...payload, grab } satisfies MovePayload,
  }), discardedEditors);
}

/**
 * The target adopted it: **the point of no return**. Detach every Session (never
 * kill one — they are running in the other Window now), and take the Workspace
 * out of the strip.
 */
async function handleDeparted(workspaceId: WorkspaceId): Promise<void> {
  const move = inFlight.get(workspaceId);
  if (!move) {
    console.warn("[workspace-move] a departure for a Workspace that was not in flight", workspaceId);
    return;
  }
  inFlight.delete(workspaceId);
  await collapseWorkspace(workspaceId);
  move.prepared.commit();
  move.settle({ moved: true });
  // Moving a Window's last Workspace away closes it — without confirming or
  // killing, because nothing ended: the Surfaces are alive
  // somewhere else (`docs/specs/standalone.md` → "Transfer").
  if (getWorkspacesSnapshot().workspaces.length <= 1) {
    forgetWorkspaceSession(workspaceId);
    // On a later task, so the caller's answer leaves first: a `dor workspace
    // move` that empties this window reports `moved` through this webview,
    // and Rust destroys the window the moment it takes `close_window`.
    setTimeout(() => {
      void invoke("close_window").catch((err) =>
        console.error("[workspace-move] close_window failed", err));
    }, 0);
    return;
  }
  closeWorkspace(workspaceId);
  forgetWorkspaceSession(workspaceId);
}

/**
 * The target never took it. Nothing was released, so there is nothing to put
 * back: drop the transferring mark and the Workspace is simply still here, its
 * xterms receiving output again the moment Rust unsuppresses them — behind the
 * replay of what they missed, where a mark had passed.
 */
function handleArrivalFailed(workspaceId: WorkspaceId, reason: string, replayIds: readonly string[]): void {
  const move = inFlight.get(workspaceId);
  if (!move) return;
  inFlight.delete(workspaceId);
  clearWorkspaceTransferring(workspaceId);
  console.warn(`[workspace-move] ${workspaceId} was not adopted (${reason}); it stays here`);
  if (replayIds.length) acceptHandBackReplay(workspaceId, replayIds);
  move.settle({ moved: false, reason });
}

/** A hand-back's replay is one since-mark slice per id over the sidecar's
 *  stdio; the same room an arrival gets. */
const HAND_BACK_REPLAY_TIMEOUT_MS = ARRIVAL_TIMEOUT_MS;

/** The token Rust echoes on a hand-back's replay. */
const handBackRequestId = (workspaceId: WorkspaceId): string => `handback-${workspaceId}`;

/**
 * Catch the replay Rust requests for a handed-back Workspace: every byte from
 * each id's mark to the hand-back went to the target, or nowhere, and its xterm
 * here stands at the mark. The replay of `outputSince(mark)` for exactly the
 * marked ids goes into the existing instances (`docs/specs/standalone.md` →
 * "Arrival queue"). Collector-free: subscribe, write, and let go on the last
 * id or the timeout.
 */
function acceptHandBackReplay(workspaceId: WorkspaceId, ids: readonly string[]): void {
  const platform = movePlatform;
  if (!platform) return;
  const requestId = handBackRequestId(workspaceId);
  const wanted = new Set(ids);
  const exited = new Map<string, number>();
  const onList = (detail: { ptys: PtyInfo[]; requestId?: string }) => {
    if (detail.requestId !== requestId) return;
    for (const pty of detail.ptys) {
      if (wanted.has(pty.id) && !pty.alive) exited.set(pty.id, pty.exitCode ?? -1);
    }
  };
  const finish = () => {
    clearTimeout(timer);
    platform.offPtyReplay(onReplay);
    platform.offPtyList(onList);
  };
  const onReplay = (detail: PtyReplayDetail) => {
    if (detail.requestId !== requestId || !wanted.delete(detail.id)) return;
    const entry = terminalRegistry.get(detail.id);
    if (entry) {
      const exitCode = exited.get(detail.id);
      writeReplay(entry, detail.data, ...(exitCode === undefined ? [] : [REPLAY_MODE_RESET]));
      if (exitCode !== undefined) {
        if (!entry.exited) entry.terminal.write(`\r\n[Process exited with code ${exitCode}]\r\n`);
        entry.exited = true;
        // As a live exit does: the replay can rebuild a command start its
        // process never finished, and that command must not read as running.
        applyTerminalSemanticEvents(detail.id, [{ type: 'commandFinish', exitCode }]);
      }
    }
    if (wanted.size === 0) finish();
  };
  platform.onPtyList(onList);
  platform.onPtyReplay(onReplay);
  const timer = setTimeout(finish, HAND_BACK_REPLAY_TIMEOUT_MS);
}

// --- Target ------------------------------------------------------------------

/**
 * Resume the arriving Workspace's Sessions and build the plan its Wall mounts
 * from. `adopt_ready` is the hop that removes the "arrived before armed" bug
 * class: the host does not list or replay anything until the collector below is
 * listening, and it answers with **exactly this arrival's** PTYs, so two
 * Workspaces landing at once cannot resume over each other's.
 *
 * **Throws rather than cold-restoring when the host never answers.** An arrival
 * whose `pty:list` did not come back is not an arrival with no PTYs: those
 * shells are still running, and restoring from the record would start a second
 * set over them. Every caller turns the throw into `adopt_failed`.
 */
async function planArrival(
  platform: PlatformAdapter,
  payload: MovePayload,
): Promise<WallBootPlans[string]> {
  // No alert seeding: the Sessions' alert state never left the sidecar, and
  // its answer to the `pty:requestInit` below re-sends it to this window.
  const ptyIds = new Set(payload.terminalIds);
  const transferred = Object.entries(payload.terminals ?? {}).filter(([id]) => ptyIds.has(id));
  for (const [id, terminal] of transferred) {
    if (terminal.semanticState) restoreTransferredTerminalState(id, terminal.semanticState);
    if (terminal.toolAnnounce) recordToolAnnounce(id, terminal.toolAnnounce);
    recordToolDirty(id, terminal.toolDirty ?? null);
    recordToolFiles(id, terminal.toolFiles ?? []);
  }
  const live = await collectLivePtys(platform, {
    // The token rides through Rust to the sidecar's `list` and comes back on the
    // answer, so two Workspaces arriving at once cannot finish on each other's.
    trigger: (requestId) => {
      void invoke("adopt_ready", { workspaceId: payload.workspaceId, requestId }).catch((err) =>
        console.error("[workspace-move] adopt_ready failed", err));
    },
    accept: (id) => ptyIds.has(id),
    timeoutMs: ARRIVAL_TIMEOUT_MS,
  });
  if (live.timedOut) {
    throw new Error(
      `the arriving Workspace's PTYs did not answer within ${ARRIVAL_TIMEOUT_MS}ms; `
      + "refusing rather than restarting shells that are still running",
    );
  }
  const terminalGrids = new Map<string, TerminalGrid>();
  for (const [id, terminal] of Object.entries(payload.terminals ?? {})) {
    if (terminal.grid) terminalGrids.set(id, terminal.grid);
    // The source's buffers come first, then the host's replay of everything
    // after each mark: together they are the whole transcript, not the sidecar's
    // bounded tail (`docs/specs/transport.md` → "Transferring a Workspace").
    if (ptyIds.has(id) && terminal.serialized) {
      live.replay.set(id, terminal.serialized + (live.replay.get(id) ?? ""));
    }
  }
  const result = resumeOrRestoreFrom(platform, live, {
    savedSession: payload.workspace.session,
    ptyIds,
    terminalGrids,
  });
  if (payload.tools) restoreToolParams(result, payload.tools);
  // Finish parsing at the source grid before the Wall can fit the target pane.
  await Promise.all([...ptyIds].map((id) => flushTerminal(id)));
  return wallBootFromResult(result);
}

/**
 * Take an arrival this window will not keep back out, whether or not its Wall
 * mounted: Sessions released, **never killed** (the shells are the source's
 * again), aux terminals dropped, the record and parked plan forgotten.
 * **Never removes the host's alert entry**, which the source goes on showing.
 */
function discardArrival(payload: MovePayload): void {
  dismissWorkspaceUi(payload.workspaceId);
  for (const id of payload.allIds) forgetAux(id);
  for (const id of new Set([...payload.terminalIds, ...payload.workspace.session.panes.map((pane) => pane.id)])) {
    if (terminalRegistry.has(id)) releaseSession(id);
    clearTerminalActivity(id);
    removeTerminalPaneState(id);
    clearToolDirty(id);
    recordToolFiles(id, []);
  }
  closeWorkspace(payload.workspaceId);
  forgetWorkspaceSession(payload.workspaceId);
  forgetWorkspaceBootPlan(payload.workspaceId);
}

/**
 * Tell Rust an arrival failed here. Resolves once the record is retired, which
 * is what lets the next `take_arrivals` leave it out; never rejects.
 */
function settleFailed(workspaceId: WorkspaceId, reason: string): Promise<void> {
  return invoke<void>("adopt_failed", { workspaceId, reason }).catch((err) =>
    console.error("[workspace-move] adopt_failed failed", err));
}

/** Mount an arriving Workspace, then release its source. */
async function adoptWorkspace(platform: PlatformAdapter, payload: MovePayload): Promise<void> {
  const { id, session } = payload.workspace;
  try {
    const plan = await planArrival(platform, payload);
    // Before `createWorkspace`, which mounts the Wall that reads it.
    setWorkspaceBootPlan(id, plan);
    // Before the store change too, so the Window blob it triggers already carries
    // the arriving Workspace's record rather than an empty one.
    publishWorkspaceSession(id, session);
    // Where in this window's strip it lands: the slot the caller named, else
    // the one under the pointer's release — this window alone knows its own
    // tabs, which is why a drag sends a point rather than an index — else the
    // end.
    const index = payload.index ?? (payload.at ? workspaceDropTarget(payload.at.x).index : undefined);
    // A carrier stays in the background: its Surface moves on and activates
    // its destination instead.
    createWorkspace({ ...metaFromRecord(payload.workspace), activate: !payload.surfaceArrival });
    if (index !== undefined) moveWorkspace(id, index);
    // Last, and only now: it is what tells the source to let the Workspace go.
    // Awaited, because a refusal is the one signal that the transaction was
    // retired underneath this window.
    try {
      await invoke("adopt_done", { workspaceId: id });
    } catch (err) {
      // The `ARRIVAL_MAX` watchdog had already expired the record and handed
      // the shells back, and the source kept the Workspace. Left mounted here
      // too, it would be live in two windows and persisted by both. A mounted
      // or unmounted arrival releases from the received payload: preparing a
      // new move here can fail on a Tool that is still starting.
      console.error("[workspace-move] adopt_done refused; unwinding the mount", err);
      discardArrival(payload);
      return;
    }
    if (payload.surfaceArrival) await adoptSurfaceArrival(payload.surfaceArrival, id);
  } catch (err) {
    console.error("[workspace-move] adoption failed; handing the Workspace back", err);
    discardArrival(payload);
    await settleFailed(id, reasonOf(err));
  }
}

/**
 * Every Workspace Rust is still holding for this window.
 *
 * Drained rather than pushed: an `emit_to` a window with no listener yet is
 * lost, and a window still booting — or torn out moments ago — is a legal drop
 * target (`docs/specs/standalone.md` → "Arrival queue"). The answer is not
 * consumed by the drain: a record leaves it only at `adopt_done` or
 * `adopt_failed`, so two drains at once would each walk a copy holding what
 * the other settles. `initWorkspaceMoves` runs one at a time.
 */
async function drainArrivals(): Promise<MovePayload[]> {
  try {
    return (await invoke<MovePayload[] | null>("take_arrivals")) ?? [];
  } catch (err) {
    console.error("[workspace-move] take_arrivals failed", err);
    return [];
  }
}

/** The registry's union less this window, for the Surface move picker. */
function showOtherWindows(union: readonly OtherWindowWorkspaces[]): void {
  setOtherWindowWorkspaces(union.filter((entries) => entries.window !== currentWindowLabel()));
}

/** Follow the other windows' Workspaces a Surface can move into: pulled once
 *  for the broadcasts sent before this listener, then followed. */
export function followOtherWindows(): void {
  let broadcast = false;
  void listenToWindow<OtherWindowWorkspaces[]>("dormouse://workspace-registry", (event) => {
    broadcast = true;
    showOtherWindows(event.payload);
  }).then(() => invoke<OtherWindowWorkspaces[]>("workspace_registry"))
    .then((union) => { if (!broadcast) showOtherWindows(union); })
    .catch((err) => console.error("[workspace-move] workspace_registry failed", err));
}

/** Listen for Workspaces arriving in, and leaving, this window. */
export function initWorkspaceMoves(platform: PlatformAdapter): void {
  movePlatform = platform;
  // One drain at a time, each pass over a fresh `take_arrivals`. A nudge that
  // lands mid-pass asks for another pass rather than starting a second loop:
  // two loops each walk their own copy of the queue, and the slower one would
  // adopt again, from its stale copy, a Workspace the other had already
  // settled, then discard the mounted Workspace when Rust refused it.
  let draining = false;
  let nudged = false;
  const adoptQueued = async () => {
    if (draining) {
      nudged = true;
      return;
    }
    draining = true;
    try {
      do {
        nudged = false;
        for (const payload of await drainArrivals()) await adoptWorkspace(platform, payload);
      } while (nudged);
    } finally {
      draining = false;
    }
  };
  void listenToWindow("dormouse://workspace-arriving", () => {
    void adoptQueued();
  });
  void listenToWindow<{ workspaceId: WorkspaceId }>("dormouse://workspace-departed", (event) => {
    return handleDeparted(event.payload.workspaceId);
  });
  void listenToWindow<{ workspaceId: WorkspaceId; reason?: string; replayIds?: string[] }>(
    "dormouse://workspace-arrival-failed",
    (event) => handleArrivalFailed(event.payload.workspaceId, event.payload.reason ?? "no reason given", event.payload.replayIds ?? []),
  );
  // Immediately, and not only on the nudge: a Workspace dropped on this window
  // while it was still booting is already in the queue, and its `emit_to`
  // reached no listener.
  void adoptQueued();
}

/**
 * Boot a window that was just torn out. Its payload is *pulled* rather than
 * pushed: an `emit_to` a window that does not exist yet is lost, so Rust queues
 * it and the new webview takes it here. Returns null for an ordinary window —
 * and for a tear-out whose Workspace could not be resumed, which then boots
 * fresh rather than blank.
 */
export async function bootFromTearOut(platform: PlatformAdapter): Promise<WallBootPlans | null> {
  // A window with a snapshot is an ordinary one restoring itself, even if
  // something was dropped on it while it booted: that arrival is mounted by
  // `initWorkspaceMoves`, over the Window this restores.
  if (platform.getWindowState?.()) return null;
  const [first, ...rest] = await drainArrivals();
  if (!first?.workspace) return null;
  const { id, session } = first.workspace;
  let plan: WallBootPlans[string];
  try {
    plan = await planArrival(platform, first);
  } catch (err) {
    // Never into `bootstrap()`: the caller falls back to a fresh Window, which
    // is a window the user can use rather than a blank one. Anything else in
    // the queue is left for `initWorkspaceMoves` to drain over it.
    console.error("[workspace-move] the torn-out Workspace could not be resumed", err);
    discardArrival(first);
    await settleFailed(id, reasonOf(err));
    return null;
  }
  try {
    await invoke("adopt_done", { workspaceId: id });
  } catch (err) {
    console.error("[workspace-move] torn-out adoption refused; starting fresh", err);
    discardArrival(first);
    return null;
  }
  // Nothing on disk yet: this window's first aggregator flush writes its
  // snapshot, and from there it is an ordinary restorable window. After the
  // plan, so a refused arrival leaves no half-installed Window behind.
  installWindowPersistence(platform, { version: PERSISTED_WINDOW_VERSION, workspaces: [workspaceRecord(first.workspace, session)], activeWorkspaceId: id });
  publishWorkspaceSession(id, session);
  // A second Workspace dropped on this window between the tear-out and this
  // drain rides in the same queue.
  for (const payload of rest) await adoptWorkspace(platform, payload);
  return { [id]: plan };
}

/** @internal Forget what this window is moving (tests). */
export function _resetWorkspaceMovesForTesting(): void {
  for (const id of inFlight.keys()) setWorkspaceTransferPending(id, false);
  inFlight.clear();
}
