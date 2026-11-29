import { getToolDirty, recordToolDirty, resetToolDirty } from 'dormouse-lib/lib/tool-dirty-store';
import { getToolAnnounce, resetToolAnnounces } from 'dormouse-lib/lib/tool-announce-store';
import { applyTerminalSemanticEvents, snapshotTerminalState, removeTerminalPaneState, countRunningSessionsIn, getTerminalPaneState, isPaneOscDriven } from 'dormouse-lib/lib/terminal-state-store';
// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlatformAdapter, PtyInfo } from "dormouse-lib/lib/platform/types";
import * as workspaceMotion from 'dormouse-lib/components/workspace-motion';
import type {
  PreparedWorkspaceTransfer,
  WorkspaceTransferPayload,
} from "dormouse-lib/components/wall/workspace-transfer";

/**
 * The two halves of a Workspace move. What is observable here is the ordering —
 * the source releases before it invokes, the target arms before it says it is
 * ready — and the two rules that keep the Sessions intact: nothing is killed,
 * and the plan is parked before the Workspace is created
 * (`docs/specs/standalone.md` → "Transfer").
 */

const mocks = vi.hoisted(() => ({
  serialize: vi.fn(() => ""),
  writes: [] as string[],
  grids: [] as unknown[],
  deferWrites: false,
  writeCallbacks: [] as (() => void)[],
  invoke: vi.fn(async (_cmd: string, _args?: unknown) => undefined as unknown),
  listen: vi.fn(async () => () => {}),
  adoptSurfaceArrival: vi.fn(async (_arrival: unknown, _hop: string) => {}),
}));
vi.mock("dormouse-lib/components/wall/surface-move", async (importOriginal) => ({
  ...await importOriginal<typeof import("dormouse-lib/components/wall/surface-move")>(),
  adoptSurfaceArrival: mocks.adoptSurfaceArrival,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));

// The resume builds real xterm instances; jsdom has no canvas, and what this
// file is about is the protocol around them.
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit(): void {}
    proposeDimensions(): { cols: number; rows: number } { return { cols: 80, rows: 24 }; }
  },
}));
vi.mock("@xterm/addon-image", () => ({ ImageAddon: class {} }));
vi.mock("@xterm/addon-serialize", () => ({ SerializeAddon: class { serialize(): string { return mocks.serialize(); } } }));
vi.mock("@xterm/addon-unicode-graphemes", () => ({ UnicodeGraphemesAddon: class {} }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    _core = { mouseStateService: { activeEncoding: "DEFAULT" } };
    constructor(options: unknown) { mocks.grids.push(options); }
    parser = { registerCsiHandler: () => ({ dispose: () => {} }) };
    modes = { mouseTrackingMode: "none" as const, bracketedPasteMode: false };
    loadAddon(): void {}
    attachCustomKeyEventHandler(): void {}
    open(): void {}
    write(data: string, callback?: () => void): void {
      mocks.writes.push(data);
      if (callback && mocks.deferWrites) mocks.writeCallbacks.push(callback);
      else callback?.();
    }
    focus(): void {}
    blur(): void {}
    onData(): { dispose: () => void } { return { dispose: () => {} }; }
    onResize(): { dispose: () => void } { return { dispose: () => {} }; }
    onWriteParsed(): { dispose: () => void } { return { dispose: () => {} }; }
    onRender(): { dispose: () => void } { return { dispose: () => {} }; }
    dispose(): void {}
  },
}));

import {
  bootFromTearOut,
  initWorkspaceMoves,
  tearOutWorkspace,
  transferWorkspaceTo,
  _resetWorkspaceMovesForTesting,
  followOtherWindows,
} from "./workspace-move";
import { workspaceDropTarget, workspaceTabRect } from "./workspace-tabs";
import { registerWallHandle, resetWallHandles, stubWallHandle } from "dormouse-lib/components/wall/wall-handles";
import {
  getWorkspaceBootPlan,
  resetWorkspaceBootPlans,
} from "dormouse-lib/components/wall/workspace-boot-plans";
import { createWorkspace, getActiveWorkspaceId, getWorkspacesSnapshot, resetWorkspaces, setWorkspaces } from "dormouse-lib/lib/workspace-store";
import { getOtherWindowWorkspaces } from "dormouse-lib/lib/other-window-workspaces";
import {
  getWindowSnapshot,
  isWorkspaceTransferPending,
  publishWorkspaceSession,
  resetWindowSessionAggregator,
} from "dormouse-lib/lib/window-session-aggregator";
import { getTerminalInstance } from "dormouse-lib/lib/terminal-registry";
import { setPlatform } from "dormouse-lib/lib/platform";
import { disposeAllSessions, getOrCreateTerminal } from "dormouse-lib/lib/terminal-registry";
import { FakePtyAdapter } from "dormouse-lib/lib/platform/fake-adapter";
import { createAlertEpisode } from "dormouse-lib/lib/alert-episode";
import { clearTerminalActivity, getActivitySnapshot, setTerminalActivity } from "dormouse-lib/lib/session-activity-store";

const WORKSPACE_ID = "ws-moving";

/** Drain the microtask chain the arrival drain runs on. */
const settle = () => new Promise((r) => setTimeout(r, 0));

/** The source's second half has gone over: the marks passed and the content
 *  followed. A hand-off resolves only when the target settles it, so a test
 *  that needs the invoke sequence waits for this rather than the call. */
const contentSent = () => vi.waitFor(() =>
  expect(mocks.invoke).toHaveBeenCalledWith("transfer_workspace_content", expect.anything()));

function payload(overrides: Partial<WorkspaceTransferPayload> = {}): WorkspaceTransferPayload {
  return {
    workspaceId: WORKSPACE_ID,
    workspace: {
      id: WORKSPACE_ID,
      name: "Deploys",
      nameIsAuto: false,
      session: {
        version: 4,
        panes: [{ id: "pane-a", title: "a", cwd: "/tmp", untouched: false, alert: null }],
      },
    },
    terminalIds: ["pane-a"],
    allIds: ["pane-a"],
    ...overrides,
  };
}

/** Rust's arrival table: what is in flight into this window, keyed by Workspace. */
let arrivals: WorkspaceTransferPayload[] = [];

/** Push one `pty:replay` at whatever this window's adapter has subscribed. */
let deliverList: (detail: { ptys: PtyInfo[]; requestId?: string }) => void = () => {};
let deliverReplay: (detail: { id: string; data: string; requestId?: string }) => void = () => {};

/** A prepared transfer whose commit is observable. */
function prepared(
  onCommit: () => void = () => {},
  overrides: Partial<WorkspaceTransferPayload> = {},
): PreparedWorkspaceTransfer {
  return { payload: payload(overrides), commit: onCommit };
}

/**
 * The host half of the protocol, in memory: an arrival lives from the source's
 * invoke until `adopt_done` or `adopt_failed` retires it, `take_arrivals` does
 * not consume, and `adopt_ready` answers with **exactly that arrival's** ids.
 *
 * The adapter's `pty:list` / `pty:replay` answer only once something asks —
 * which is the property the `adopt_ready` hop exists to guarantee.
 */
function fakePlatform(
  order: string[] = [],
  opts: { answer?: boolean; marks?: Record<string, number>; stamp?: boolean; beforeReplay?: () => void } = {},
): PlatformAdapter {
  const platform = new FakePtyAdapter();
  // Fanned out to every subscriber, as `TauriAdapter` does: one slot would let
  // a second collector silently unsubscribe the first.
  const listHandlers = new Set<(detail: { ptys: PtyInfo[]; requestId?: string }) => void>();
  const replayHandlers = new Set<(detail: { id: string; data: string; requestId?: string }) => void>();
  const listHandler = (detail: { ptys: PtyInfo[]; requestId?: string }) => { for (const handler of [...listHandlers]) handler(detail); };
  const replayHandler = (detail: { id: string; data: string; requestId?: string }) => { for (const handler of [...replayHandlers]) handler(detail); };
  vi.spyOn(platform, "onPtyList").mockImplementation((handler) => { listHandlers.add(handler); });
  vi.spyOn(platform, "offPtyList").mockImplementation((handler) => { listHandlers.delete(handler); });
  vi.spyOn(platform, "onPtyReplay").mockImplementation((handler) => { replayHandlers.add(handler); });
  vi.spyOn(platform, "offPtyReplay").mockImplementation((handler) => { replayHandlers.delete(handler); });
  // What Rust routes to this window unasked: a hand-back's since-mark replay.
  deliverReplay = replayHandler;
  deliverList = listHandler;
  let markedHandler: ((detail: { id: string; mark: number; requestId?: string }) => void) | null = null;
  (platform as unknown as { onPtyMarked: unknown }).onPtyMarked = (handler: typeof markedHandler) => {
    markedHandler = handler;
    return () => { markedHandler = null; };
  };
  vi.spyOn(platform, "requestInit").mockImplementation(() => {
    throw new Error("an arrival must never ask for the whole Window");
  });
  mocks.invoke.mockImplementation(async (cmd: string, args?: unknown) => {
    order.push(cmd);
    const workspaceId = (args as { workspaceId?: string; payload?: { workspaceId?: string } } | undefined)?.workspaceId
      ?? (args as { payload?: { workspaceId?: string } } | undefined)?.payload?.workspaceId;
    const settle = () => {
      const at = arrivals.findIndex((arrival) => arrival.workspaceId === workspaceId);
      if (at < 0) throw new Error(`no arrival of '${workspaceId}'`);
      arrivals.splice(at, 1);
    };
    if (cmd === "take_arrivals") return arrivals.map((arrival) => ({ ...arrival }));
    if (cmd === "transfer_workspace" || cmd === "open_workspace_window") {
      // The host stamps each id's mark in the stream, behind every byte the
      // source was sent; the source serializes at that line. Stamped *before*
      // the invoke resolves, as Rust does inside `begin_arrival`: a source that
      // only listens once the invoke is back misses every one of them.
      const ids = opts.stamp === false ? [] : (args as { payload: { terminalIds: string[] } }).payload.terminalIds;
      for (const id of ids) markedHandler?.({ id, mark: opts.marks?.[id] ?? 0, requestId: `mark-${workspaceId}` });
    }
    if (cmd === "adopt_done" || cmd === "adopt_failed") { settle(); return undefined; }
    if (cmd === "adopt_ready") {
      const arrival = arrivals.find((entry) => entry.workspaceId === workspaceId);
      if (!arrival) throw new Error(`no arrival of '${workspaceId}'`);
      if (opts.answer === false) return undefined;
      order.push(`answered:${workspaceId}`);
      opts.beforeReplay?.();
      // The host echoes the collector's own token, and lists exactly this
      // arrival's ids: two arrivals at once must not finish on each other's.
      const requestId = (args as { requestId?: string } | undefined)?.requestId;
      listHandler({
        ptys: arrival.terminalIds.map((id) => ({ id, alive: true }) as PtyInfo),
        requestId,
      });
      for (const id of arrival.terminalIds) {
        replayHandler({ id, data: `scrollback:${id}`, requestId });
      }
    }
    return undefined;
  });
  setPlatform(platform);
  return platform;
}

beforeEach(() => {
  mocks.deferWrites = false;
  mocks.writeCallbacks.length = 0;
  mocks.grids.length = 0;
  vi.clearAllMocks();
  mocks.serialize.mockReset().mockReturnValue("");
  mocks.writes.length = 0;
  arrivals = [];
  resetToolDirty();
  disposeAllSessions();
  mocks.invoke.mockResolvedValue(undefined);
  mocks.listen.mockResolvedValue(() => {});
  resetWallHandles();
  resetWorkspaceBootPlans();
  resetWorkspaces();
  resetWindowSessionAggregator();
  clearTerminalActivity();
  _resetWorkspaceMovesForTesting();
});

/** Fire the listener `initWorkspaceMoves` registered for `event`. */
const emit = async (event: string, data: unknown) => {
  const calls = mocks.listen.mock.calls as unknown as Array<[string, (e: { payload: unknown }) => void | Promise<void>]>;
  await calls.find(([name]) => name === event)![1]({ payload: data });
  await new Promise((r) => setTimeout(r, 0));
};

describe("the source half", () => {
  it.each([true, false])("refuses dirty editors without explicit discard (existing window: %s)", async (existing) => {
    const prepare = vi.fn(async () => prepared());
    registerWallHandle(stubWallHandle(WORKSPACE_ID, {
      dirtyToolIds: () => ["editor"], prepareWorkspaceTransfer: prepare,
    }));
    const moving = existing ? transferWorkspaceTo(WORKSPACE_ID, "ws-2")
      : tearOutWorkspace(WORKSPACE_ID, { x: 90, y: 12 });
    await expect(moving).resolves.toMatchObject({ moved: false, reason: expect.stringContaining("unsaved changes") });
    expect(prepare).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(isWorkspaceTransferPending(WORKSPACE_ID)).toBe(false);
  });

  it("rechecks editors after asynchronous preparation, allowing only explicit discards", async () => {
    let dirty: string[] = ["discarded"];
    let finish!: (value: PreparedWorkspaceTransfer) => void;
    registerWallHandle(stubWallHandle(WORKSPACE_ID, {
      dirtyToolIds: () => dirty,
      prepareWorkspaceTransfer: () => new Promise(resolve => { finish = resolve; }),
    }));
    const moving = transferWorkspaceTo(WORKSPACE_ID, "ws-2", undefined, undefined, ["discarded"]);
    expect(isWorkspaceTransferPending(WORKSPACE_ID)).toBe(true);
    dirty = ["discarded", "new-edit"];
    finish(prepared());
    await expect(moving).resolves.toMatchObject({ moved: false, reason: expect.stringContaining("unsaved changes") });
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(isWorkspaceTransferPending(WORKSPACE_ID)).toBe(false);
  });

  it('collapses only after adoption and keeps the source until its animation finishes', async () => {
    createWorkspace({ id: WORKSPACE_ID });
    const commit = vi.fn();
    registerWallHandle(stubWallHandle(WORKSPACE_ID, { prepareWorkspaceTransfer: async () => prepared(commit) }));
    initWorkspaceMoves(fakePlatform());
    let finish!: () => void;
    const collapse = vi.spyOn(workspaceMotion, 'collapseWorkspace').mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    try {
      const moved = transferWorkspaceTo(WORKSPACE_ID, 'ws-2');
      await contentSent();
      expect(collapse).not.toHaveBeenCalled();
      const departure = emit('dormouse://workspace-departed', { workspaceId: WORKSPACE_ID });
      expect(collapse).toHaveBeenCalledWith(WORKSPACE_ID);
      expect(commit).not.toHaveBeenCalled();
      expect(getWorkspacesSnapshot().workspaces.some(workspace => workspace.id === WORKSPACE_ID)).toBe(true);
      finish();
      await departure;
      expect(commit).toHaveBeenCalledOnce();
      await expect(moved).resolves.toEqual({ moved: true });
    } finally {
      collapse.mockRestore();
    }
  });

  it.each([false, true])("prepares and commits only on adoption (explicit discard: %s)", async (discard) => {
    const order: string[] = [];
    registerWallHandle(stubWallHandle(WORKSPACE_ID, {
      dirtyToolIds: () => discard ? ["editor"] : [],
      prepareWorkspaceTransfer: async () => {
        order.push("prepare");
        return prepared(() => order.push("commit"));
      },
    }));
    initWorkspaceMoves(fakePlatform(order));

    const moved = transferWorkspaceTo(WORKSPACE_ID, "ws-2", { x: 10, y: 4 }, undefined, discard ? ["editor"] : []);
    await contentSent();

    // The record is built while the Sessions are live. Nothing is released at
    // the invoke: the target can still refuse, and a Workspace released here
    // would have no Sessions and no window that owned them. The content
    // follows once the marks pass.
    expect(order.filter((cmd) => cmd !== "take_arrivals"))
      .toEqual(["prepare", "transfer_workspace", "transfer_workspace_content"]);
    const [, args] = mocks.invoke.mock.calls.find(([cmd]) => cmd === "transfer_workspace")!;
    expect(args).toMatchObject({ to: "ws-2", payload: { at: { x: 10, y: 4 }, terminalIds: ["pane-a"] } });
    expect(order).not.toContain("commit");

    await emit("dormouse://workspace-departed", { workspaceId: WORKSPACE_ID });
    expect(order).toContain("commit");
    // `moved` is the target's adoption, not the host taking the invoke: a
    // caller told sooner (`dor workspace move`) would read a move that can
    // still be handed back.
    await expect(moved).resolves.toEqual({ moved: true });
  });

  it("carries a strip slot named outright, which the target reads ahead of a pointer", async () => {
    registerWallHandle(stubWallHandle(WORKSPACE_ID, { prepareWorkspaceTransfer: async () => prepared() }));
    initWorkspaceMoves(fakePlatform());

    void transferWorkspaceTo(WORKSPACE_ID, "ws-2", undefined, 2);
    await settle();

    const [, args] = mocks.invoke.mock.calls.find(([cmd]) => cmd === "transfer_workspace")!;
    expect(args).toMatchObject({ to: "ws-2", payload: { index: 2 } });
    expect((args as { payload: { at?: unknown } }).payload.at).toBeUndefined();
  });

  it("keeps a transferring Workspace out of every snapshot until it settles", async () => {
    // Its shells already belong to the target, so a quit in the gap must not
    // write the same Workspace into two Windows and restore it twice.
    initWorkspaceMoves(fakePlatform());
    publishWorkspaceSession(WORKSPACE_ID, payload().workspace.session);
    createWorkspace({ id: WORKSPACE_ID, name: "Deploys" });
    registerWallHandle(stubWallHandle(WORKSPACE_ID, {
      prepareWorkspaceTransfer: async () => prepared(),
    }));
    expect(getWindowSnapshot().workspaces.map((w) => w.id)).toContain(WORKSPACE_ID);

    const moved = transferWorkspaceTo(WORKSPACE_ID, "ws-2", { x: 10, y: 4 });
    await settle();
    expect(getWindowSnapshot().workspaces.map((w) => w.id)).not.toContain(WORKSPACE_ID);

    // Refused: it is this Window's again, snapshot included, and the caller
    // hears the host's reason rather than `moved`.
    await emit("dormouse://workspace-arrival-failed", { workspaceId: WORKSPACE_ID, reason: "closed" });
    expect(getWindowSnapshot().workspaces.map((w) => w.id)).toContain(WORKSPACE_ID);
    await expect(moved).resolves.toEqual({ moved: false, reason: "closed" });
  });

  it("keeps the Workspace, with its Sessions, when the target never adopts it", async () => {
    // The target window closed mid-arrival: Rust hands the shells back and says
    // so. Nothing was released, so there is nothing to restore.
    const committed = vi.fn();
    initWorkspaceMoves(fakePlatform());
    registerWallHandle(stubWallHandle(WORKSPACE_ID, {
      prepareWorkspaceTransfer: async () => prepared(committed),
    }));
    createWorkspace({ id: WORKSPACE_ID, name: "Deploys" });

    const moved = transferWorkspaceTo(WORKSPACE_ID, "ws-2", { x: 10, y: 4 });
    await settle();
    await emit("dormouse://workspace-arrival-failed", {
      workspaceId: WORKSPACE_ID,
      reason: "the target window closed mid-arrival",
    });

    expect(committed).not.toHaveBeenCalled();
    expect(getWorkspacesSnapshot().workspaces.map((w) => w.id)).toContain(WORKSPACE_ID);
    await expect(moved).resolves.toEqual({ moved: false, reason: "the target window closed mid-arrival" });
  });

  it("writes a hand-back's since-mark replay into the xterms that never left", async () => {
    // Between the mark and the hand-back every byte went to the target, or
    // nowhere. Rust replays that slice to this window; it lands in the existing
    // instances, and no Session is restarted or killed for it.
    const platform = fakePlatform([], { marks: { "pane-a": 42 } });
    const killed = vi.spyOn(platform, "killPty");
    initWorkspaceMoves(platform);
    getOrCreateTerminal("pane-a");
    registerWallHandle(stubWallHandle(WORKSPACE_ID, {
      prepareWorkspaceTransfer: async () => prepared(),
    }));
    createWorkspace({ id: WORKSPACE_ID, name: "Deploys" });
    void transferWorkspaceTo(WORKSPACE_ID, "ws-2", { x: 10, y: 4 });
    await contentSent();
    mocks.writes.length = 0;

    await emit("dormouse://workspace-arrival-failed", { workspaceId: WORKSPACE_ID, reason: "wedged", replayIds: ["pane-a"] });
    // Another collection's replay is not this one's.
    deliverReplay({ id: "pane-a", data: "not-mine", requestId: "boot-1" });
    deliverReplay({ id: "pane-a", data: "since-the-mark", requestId: `handback-${WORKSPACE_ID}` });

    expect(mocks.writes).toEqual(["since-the-mark"]);
    expect(killed).not.toHaveBeenCalled();
    // The last id lets go of the adapter.
    expect(platform.offPtyReplay).toHaveBeenCalled();
    deliverReplay({ id: "pane-a", data: "late", requestId: `handback-${WORKSPACE_ID}` });
    expect(mocks.writes).toEqual(["since-the-mark"]);
  });

  it("marks a handed-back exited PTY dead after replaying its final bytes", async () => {
    const platform = fakePlatform();
    initWorkspaceMoves(platform);
    const entry = getOrCreateTerminal("pane-a");
    registerWallHandle(stubWallHandle(WORKSPACE_ID, { prepareWorkspaceTransfer: async () => prepared() }));
    const transfer = transferWorkspaceTo(WORKSPACE_ID, "ws-2", { x: 0, y: 0 });
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("transfer_workspace_content", expect.anything()));
    await emit("dormouse://workspace-arrival-failed", { workspaceId: WORKSPACE_ID, replayIds: ["pane-a"] });
    const requestId = `handback-${WORKSPACE_ID}`;
    deliverList({ ptys: [{ id: "pane-a", alive: false, exitCode: 7 }], requestId });
    mocks.writes.length = 0;
    // The replay rebuilt a command start its process never finished.
    applyTerminalSemanticEvents("pane-a", [{ type: "commandStart", source: "osc633_boundaries" }]);
    deliverReplay({ id: "pane-a", data: "final-output", requestId });
    await transfer;
    expect(entry.exited).toBe(true);
    expect(getTerminalPaneState("pane-a").currentCommand).toBeNull();
    expect(mocks.writes[0]).toContain("final-output");
    expect(mocks.writes[mocks.writes.length - 1]).toContain("Process exited with code 7");
    expect(platform.offPtyList).toHaveBeenCalled();
  });

  it("receives recovery replay when hand-back precedes the source invoke reply", async () => {
    const platform = fakePlatform();
    initWorkspaceMoves(platform);
    getOrCreateTerminal("pane-a");
    createWorkspace({ id: WORKSPACE_ID });
    registerWallHandle(stubWallHandle(WORKSPACE_ID, { prepareWorkspaceTransfer: async () => prepared() }));
    const host = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (cmd, args) => {
      const result = await host(cmd, args);
      if (cmd === "transfer_workspace") {
        await emit("dormouse://workspace-arrival-failed", { workspaceId: WORKSPACE_ID, replayIds: ["pane-a"] });
        mocks.writes.length = 0;
        deliverReplay({ id: "pane-a", data: "early-gap", requestId: `handback-${WORKSPACE_ID}` });
      }
      return result;
    });
    await transferWorkspaceTo(WORKSPACE_ID, "ws-2", { x: 0, y: 0 });
    expect(mocks.writes).toEqual(["early-gap"]);
    expect(mocks.invoke).not.toHaveBeenCalledWith("transfer_workspace_content", expect.anything());
  });

  it("keeps the first move recoverable when the same tab is dropped twice", async () => {
    initWorkspaceMoves(fakePlatform());
    getOrCreateTerminal("pane-a");
    registerWallHandle(stubWallHandle(WORKSPACE_ID, { prepareWorkspaceTransfer: async () => prepared() }));
    const host = mocks.invoke.getMockImplementation()!;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    mocks.invoke.mockImplementation(async (cmd, args) => {
      const result = await host(cmd, args);
      if (cmd === "transfer_workspace") await blocked;
      return result;
    });
    const first = transferWorkspaceTo(WORKSPACE_ID, "ws-2", { x: 0, y: 0 });
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("transfer_workspace", expect.anything()));
    await transferWorkspaceTo(WORKSPACE_ID, "ws-3", { x: 0, y: 0 });
    expect(mocks.invoke.mock.calls.filter(([cmd]) => cmd === "transfer_workspace")).toHaveLength(1);
    release();
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("transfer_workspace_content", expect.anything()));
    await emit("dormouse://workspace-arrival-failed", { workspaceId: WORKSPACE_ID, replayIds: ["pane-a"] });
    mocks.writes.length = 0;
    deliverReplay({ id: "pane-a", data: "first-move-gap", requestId: `handback-${WORKSPACE_ID}` });
    await first;
    expect(mocks.writes).toEqual(["first-move-gap"]);
  });

  it("accepts no hand-back replay for an id the host never marked", async () => {
    // An unmarked id was serialized whole and its xterm still holds every
    // byte: Rust asks the sidecar for nothing, and a whole-buffer replay
    // arriving anyway would paint the transcript twice.
    vi.useFakeTimers();
    try {
      const platform = fakePlatform([], { stamp: false });
      initWorkspaceMoves(platform);
      getOrCreateTerminal("pane-a");
      registerWallHandle(stubWallHandle(WORKSPACE_ID, {
        prepareWorkspaceTransfer: async () => prepared(),
      }));
      createWorkspace({ id: WORKSPACE_ID, name: "Deploys" });
      const moved = transferWorkspaceTo(WORKSPACE_ID, "ws-2", { x: 10, y: 4 });
      await vi.advanceTimersByTimeAsync(3000); // past the mark wait
      await vi.advanceTimersByTimeAsync(0); // the content follows the serialization
      const [, args] = mocks.invoke.mock.calls.find(([cmd]) => cmd === "transfer_workspace_content")!;
      expect(args).toMatchObject({ content: { terminals: { "pane-a": { serialized: "" } } } });
      mocks.writes.length = 0;

      const failed = emit("dormouse://workspace-arrival-failed", { workspaceId: WORKSPACE_ID, reason: "wedged", replayIds: [] });
      await vi.advanceTimersByTimeAsync(1);
      await failed;
      deliverReplay({ id: "pane-a", data: "whole-buffer", requestId: `handback-${WORKSPACE_ID}` });

      expect(mocks.writes).toEqual([]);
      expect(getWorkspacesSnapshot().workspaces.map((w) => w.id)).toContain(WORKSPACE_ID);
      // The move itself settles on the hand-back, with its reason.
      expect(await moved).toEqual({ moved: false, reason: "wedged" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases only the Workspace that departed", async () => {
    // Two in flight into the same window: one landing must not take the other
    // with it (Rust announces one departure per arrival, from its `adopt_done`).
    const committed = { first: vi.fn(), second: vi.fn() };
    initWorkspaceMoves(fakePlatform());
    for (const [id, commit] of [["ws-a", committed.first], ["ws-b", committed.second]] as const) {
      createWorkspace({ id, name: id });
      registerWallHandle(stubWallHandle(id, {
        prepareWorkspaceTransfer: async () => prepared(commit, { workspaceId: id }),
      }));
      void transferWorkspaceTo(id, "ws-2", { x: 0, y: 0 });
      await settle();
    }

    await emit("dormouse://workspace-departed", { workspaceId: "ws-a" });

    expect(committed.first).toHaveBeenCalledTimes(1);
    expect(committed.second).not.toHaveBeenCalled();
    expect(getWorkspacesSnapshot().workspaces.map((w) => w.id)).toContain("ws-b");
  });

  it("recovers serialization failure through host hand-back before another move", async () => {
    initWorkspaceMoves(fakePlatform());
    getOrCreateTerminal("pane-a");
    createWorkspace({ id: WORKSPACE_ID });
    publishWorkspaceSession(WORKSPACE_ID, payload().workspace.session);
    const committed = vi.fn();
    registerWallHandle(stubWallHandle(WORKSPACE_ID, {
      prepareWorkspaceTransfer: async () => prepared(committed),
    }));
    mocks.serialize.mockImplementationOnce(() => { throw new Error("serialize failed"); });
    const moving = transferWorkspaceTo(WORKSPACE_ID, "ws-2");
    let finished = false;
    void moving.then(() => { finished = true; });
    await vi.waitFor(() => expect(mocks.serialize).toHaveBeenCalled());
    await settle();
    expect(finished).toBe(false);
    expect(isWorkspaceTransferPending(WORKSPACE_ID)).toBe(true);
    expect(getWindowSnapshot().workspaces.map(w => w.id)).not.toContain(WORKSPACE_ID);
    expect(mocks.invoke).not.toHaveBeenCalledWith("transfer_workspace_content", expect.anything());
    await expect(transferWorkspaceTo(WORKSPACE_ID, "ws-3"))
      .resolves.toEqual({ moved: false, reason: "Workspace is already in flight" });

    // Rust's ARRIVAL_MAX watchdog returns ownership even without submitted content.
    await emit("dormouse://workspace-arrival-failed", {
      workspaceId: WORKSPACE_ID, reason: "arrival timed out", replayIds: ["pane-a"],
    });
    deliverReplay({ id: "pane-a", data: "missed output", requestId: `handback-${WORKSPACE_ID}` });
    await expect(moving).resolves.toEqual({ moved: false, reason: "arrival timed out" });
    expect(isWorkspaceTransferPending(WORKSPACE_ID)).toBe(false);
    expect(getWindowSnapshot().workspaces.map(w => w.id)).toContain(WORKSPACE_ID);
    expect(mocks.writes).toContain("missed output");
    expect(committed).not.toHaveBeenCalled();

    const retry = transferWorkspaceTo(WORKSPACE_ID, "ws-3");
    await contentSent();
    await emit("dormouse://workspace-departed", { workspaceId: WORKSPACE_ID });
    await expect(retry).resolves.toEqual({ moved: true });
  });

  it("leaves the source Workspace intact when the host refuses", async () => {
    // The target window can close between the drag's last probe and the drop.
    mocks.invoke.mockRejectedValue(new Error("no window 'ws-2'"));
    const committed = vi.fn();
    registerWallHandle(stubWallHandle(WORKSPACE_ID, {
      prepareWorkspaceTransfer: async () => prepared(committed),
    }));

    // A refused invoke settles at once, with the host's reason.
    await expect(transferWorkspaceTo(WORKSPACE_ID, "ws-2", { x: 10, y: 4 }))
      .resolves.toEqual({ moved: false, reason: "no window 'ws-2'" });

    expect(committed).not.toHaveBeenCalled();
  });

  it("keeps a newer move's guard when an older invoke is refused after its hand-back", async () => {
    // A hand-back can settle a move while its invoke still waits on Rust; that
    // invoke's late refusal belongs to the settled move, not to the next one.
    initWorkspaceMoves(fakePlatform());
    createWorkspace({ id: WORKSPACE_ID, name: "Deploys" });
    registerWallHandle(stubWallHandle(WORKSPACE_ID, { prepareWorkspaceTransfer: async () => prepared() }));
    let refuse!: (error: Error) => void;
    mocks.invoke.mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));

    const first = transferWorkspaceTo(WORKSPACE_ID, "ws-2", { x: 0, y: 0 });
    await settle();
    await emit("dormouse://workspace-arrival-failed", { workspaceId: WORKSPACE_ID, reason: "closed" });
    expect(isWorkspaceTransferPending(WORKSPACE_ID)).toBe(false);

    void transferWorkspaceTo(WORKSPACE_ID, "ws-3", { x: 0, y: 0 });
    await settle();
    expect(isWorkspaceTransferPending(WORKSPACE_ID)).toBe(true);

    refuse(new Error("no window 'ws-2'"));
    await first;
    expect(isWorkspaceTransferPending(WORKSPACE_ID)).toBe(true);
  });

  it("leaves the source Workspace intact when the tear-out cannot build a window", async () => {
    mocks.invoke.mockRejectedValue(new Error("build window ws-3: no display"));
    const committed = vi.fn();
    registerWallHandle(stubWallHandle(WORKSPACE_ID, {
      prepareWorkspaceTransfer: async () => prepared(committed),
    }));

    await expect(tearOutWorkspace(WORKSPACE_ID, { x: 90, y: 12 }))
      .resolves.toEqual({ moved: false, reason: "build window ws-3: no display" });

    expect(committed).not.toHaveBeenCalled();
  });

  it("tears out into a new window carrying the tab's grab offset", async () => {
    registerWallHandle(stubWallHandle(WORKSPACE_ID, { prepareWorkspaceTransfer: async () => prepared() }));
    // Only Rust knows where the cursor is on screen, so the payload carries
    // where the tab should sit inside the new window rather than a position.
    void tearOutWorkspace(WORKSPACE_ID, { x: 90, y: 12 });
    await settle();
    expect(mocks.invoke).toHaveBeenCalledWith("open_workspace_window", {
      payload: expect.objectContaining({ grab: { x: 90, y: 12 } }),
    });
  });

  it("does nothing when the Workspace has no mounted Wall", async () => {
    await expect(transferWorkspaceTo("gone", "ws-2", { x: 0, y: 0 })).resolves.toMatchObject({ moved: false });
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});

describe("the target half", () => {

  it("keeps a Surface's carrier in the background and moves the Surface on once adopted", async () => {
    createWorkspace({ id: "ws-here", name: "Here" });
    const surfaceArrival = { surfaceId: "pane-a", workspaceId: "ws-here", from: "ws-far" };
    arrivals = [{ ...payload(), surfaceArrival } as WorkspaceTransferPayload];
    const order: string[] = [];
    mocks.adoptSurfaceArrival.mockImplementation(async () => { order.push("move on"); });
    const platform = fakePlatform();
    const invoke = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (cmd, args) => {
      if (cmd === "adopt_done") order.push("adopt_done");
      return invoke(cmd, args);
    });
    initWorkspaceMoves(platform);
    await settle();
    expect(order).toEqual(["adopt_done", "move on"]);
    expect(mocks.adoptSurfaceArrival).toHaveBeenCalledWith(surfaceArrival, WORKSPACE_ID);
    expect(getActiveWorkspaceId()).toBe("ws-here");
  });

  it("lists every other window's Workspaces for the Surface move picker, never this one's", async () => {
    // The pull answers first, then a broadcast supersedes it.
    mocks.invoke.mockImplementation(async (cmd) => (cmd === "workspace_registry" ? [{ window: "ws-3", workspaces: [] }] : undefined));
    followOtherWindows();
    await settle();
    expect(getOtherWindowWorkspaces()).toEqual([{ window: "ws-3", workspaces: [] }]);
    const far = { window: "ws-2", workspaces: [{ id: "workspace:9", name: "far" }] };
    await emit("dormouse://workspace-registry", [{ window: "main", workspaces: [{ id: "workspace:2", name: "here" }] }, far]);
    expect(getOtherWindowWorkspaces()).toEqual([far]);
  });

  // The Sessions' alert state never left the sidecar's one manager, which
  // re-sends it to whichever window collects them. A spawn starts it over and a
  // kill removes it, so an arrival that did either would overwrite a live ring
  // or TODO (docs/specs/alert.md → Live Workspace transfer).
  it("never spawns or kills over an arrival's live Sessions", async () => {
    const platform = fakePlatform();
    const spawn = vi.spyOn(platform, "spawnPty");
    const kill = vi.spyOn(platform, "killPty");
    arrivals = [payload()];
    arrivals[0].workspace.session.panes[0].alert = { status: "WATCHING_DISABLED", todo: true, notification: null };
    initWorkspaceMoves(platform);
    await settle();
    expect(getWorkspaceBootPlan(WORKSPACE_ID)?.initialPaneIds).toEqual(["pane-a"]);
    expect(spawn).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
  });

  it("mounts a browser-only arrival, which names no PTYs at all", async () => {
    // The record says `terminalIds: []`, so the host answers with an empty
    // list at once rather than leaving the collector to sit out its timeout.
    const platform = fakePlatform();
    arrivals = [payload({ terminalIds: [], allIds: ["browser-1"] })];

    initWorkspaceMoves(platform);
    await settle();

    expect(getWorkspacesSnapshot().workspaces.map((w) => w.name)).toContain("Deploys");
    expect(mocks.invoke).toHaveBeenCalledWith("adopt_done", { workspaceId: WORKSPACE_ID });
  });

  it("mounts each arrival once, however often the queue is drained", async () => {
    // `take_arrivals` does not consume: the record settles at `adopt_done`, and
    // the boot drain and the nudge overlap by design.
    const platform = fakePlatform();
    arrivals = [payload()];
    initWorkspaceMoves(platform);
    await emit("dormouse://workspace-arriving", undefined);
    await settle();

    expect(getWorkspacesSnapshot().workspaces.filter((w) => w.id === WORKSPACE_ID)).toHaveLength(1);
  });

  it("never adopts an arrival again from a drain that started before it settled", async () => {
    // Two Workspaces queued for one window, and a nudge while the first is
    // still resuming. A second loop over its own copy of the queue would adopt
    // the quick one; the first loop, reaching its now stale copy, would adopt
    // it again, be refused, and discard the Workspace that had mounted.
    vi.useFakeTimers();
    try {
      const order: string[] = [];
      const platform = fakePlatform();
      const host = mocks.invoke.getMockImplementation()!;
      let answerSlow!: () => void;
      const slowAnswered = new Promise<void>((resolve) => { answerSlow = resolve; });
      mocks.invoke.mockImplementation(async (cmd: string, args?: unknown) => {
        const id = (args as { workspaceId?: string } | undefined)?.workspaceId;
        if (cmd === "adopt_ready" && id === "ws-slow") await slowAnswered;
        if (cmd.startsWith("adopt_")) order.push(`${cmd}:${id}`);
        return host(cmd, args);
      });
      const arrival = (id: string, pane: string): WorkspaceTransferPayload => payload({
        workspaceId: id,
        workspace: { ...payload().workspace, id, session: { version: 4, panes: [{ id: pane, title: pane, cwd: "/tmp", untouched: false, alert: null }] } },
        terminalIds: [pane],
        allIds: [pane],
      });
      arrivals = [arrival("ws-slow", "pane-slow"), arrival("ws-fast", "pane-fast")];

      initWorkspaceMoves(platform);
      await vi.advanceTimersByTimeAsync(0);
      const calls = mocks.listen.mock.calls as unknown as Array<[string, (e: { payload: unknown }) => void]>;
      calls.find(([name]) => name === "dormouse://workspace-arriving")![1]({ payload: undefined });
      await vi.advanceTimersByTimeAsync(10);
      answerSlow();
      // Past the collector's timeout, which is how long a refused re-adoption
      // takes to discard what it finds mounted.
      await vi.advanceTimersByTimeAsync(5000);

      expect(order.filter((entry) => entry.endsWith(":ws-fast"))).toEqual(["adopt_ready:ws-fast", "adopt_done:ws-fast"]);
      expect(getWorkspacesSnapshot().workspaces.map((w) => w.id)).toEqual(expect.arrayContaining(["ws-slow", "ws-fast"]));
      expect(getTerminalInstance("pane-fast")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lands at the slot the payload names, ahead of the pointer's", async () => {
    // `dor workspace move --window ws-2 --index 0` names the target's slot
    // outright; a drag sends only a point, and with no tab under it appends.
    createWorkspace({ id: "ws-here", name: "Here" });
    arrivals = [{ ...payload(), index: 0, at: { x: 900, y: 0 } } as WorkspaceTransferPayload];

    initWorkspaceMoves(fakePlatform());
    await settle();

    expect(getWorkspacesSnapshot().workspaces[0]?.id).toBe(WORKSPACE_ID);
  });

  it("lands a pinned arrival in this window's pinned group, clamping the slot it names", async () => {
    createWorkspace({ id: "ws-here", name: "Here" });
    createWorkspace({ id: "ws-pinned", name: "Notes", pinned: true });
    const pinnedPayload = payload();
    arrivals = [{ ...pinnedPayload, workspace: { ...pinnedPayload.workspace, pinned: true }, index: 0 } as WorkspaceTransferPayload];

    initWorkspaceMoves(fakePlatform());
    await settle();

    const workspaces = getWorkspacesSnapshot().workspaces;
    expect(workspaces.map((w) => w.id).slice(-2)).toEqual([WORKSPACE_ID, "ws-pinned"]);
    expect(workspaces.find((w) => w.id === WORKSPACE_ID)?.pinned).toBe(true);
  });

  it("lands a pinned arrival with no slot at the end of this window's pinned group", async () => {
    createWorkspace({ id: "ws-here", name: "Here" });
    createWorkspace({ id: "ws-pinned", name: "Notes", pinned: true });
    const pinnedPayload = payload();
    arrivals = [{ ...pinnedPayload, workspace: { ...pinnedPayload.workspace, pinned: true } }];

    initWorkspaceMoves(fakePlatform());
    await settle();

    expect(getWorkspacesSnapshot().workspaces.map((w) => w.id).slice(-2)).toEqual(["ws-pinned", WORKSPACE_ID]);
  });

  it("hands the Workspace back when the host never answers, rather than restarting live shells", async () => {
    // A timed-out collection is not a collection that found no PTYs: those
    // shells are still running, and a cold restore would start a second set.
    vi.useFakeTimers();
    try {
      const platform = fakePlatform([], { answer: false });
      const moving = payload();
      moving.workspace.session.panes.push({ ...moving.workspace.session.panes[0]!, id: "browser-1", surfaceType: "browser" });
      moving.allIds.push("browser-1");
      const kill = vi.spyOn(platform, "killPty");
      arrivals = [moving];
      initWorkspaceMoves(platform);
      await vi.advanceTimersByTimeAsync(5000);
      // The source still shows these Sessions: their processes and alert
      // entries are its.
      expect(kill).not.toHaveBeenCalled();

      expect(getWorkspacesSnapshot().workspaces.map((w) => w.name)).not.toContain("Deploys");
      expect(getWorkspaceBootPlan(WORKSPACE_ID)).toEqual({});
      expect(mocks.invoke).toHaveBeenCalledWith("adopt_failed", expect.objectContaining({
        workspaceId: WORKSPACE_ID,
      }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("unwinds an expired arrival without preparing another move, even while a Tool is starting", async () => {
    const platform = fakePlatform();
    const killPty = vi.spyOn(platform, "killPty");
    const host = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (cmd: string, args?: unknown) => {
      // The `ARRIVAL_MAX` watchdog retired the record while this window was
      // wedged between the drain and the mount: Rust has handed the shells
      // back to the source, so `adopt_done` finds no arrival to settle.
      if (cmd === "adopt_done") {
        expect(getTerminalInstance("pane-a")).not.toBeNull();
        arrivals = [];
      }
      return host(cmd, args);
    });
    const prepare = vi.fn(async () => { throw new Error("Wait for the Tool browser to connect before moving this Workspace"); });
    registerWallHandle(stubWallHandle(WORKSPACE_ID, { prepareWorkspaceTransfer: prepare }));
    arrivals = [payload()];
    initWorkspaceMoves(platform);
    await settle();
    await settle();

    expect(mocks.invoke).toHaveBeenCalledWith("adopt_done", { workspaceId: WORKSPACE_ID });
    // The source kept the Workspace, so this window holds none of it: not in
    // the store, not in the snapshot it writes, no plan parked for it.
    expect(getWorkspacesSnapshot().workspaces.map((w) => w.id)).not.toContain(WORKSPACE_ID);
    expect(getWindowSnapshot().workspaces.map((w) => w.id)).not.toContain(WORKSPACE_ID);
    expect(getWorkspaceBootPlan(WORKSPACE_ID)).toEqual({});
    // Its Sessions were released — the shells are the source's again — and
    // nothing was killed.
    expect(prepare).not.toHaveBeenCalled();
    expect(getTerminalInstance("pane-a")).toBeNull();
    expect(killPty).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalledWith("adopt_failed", expect.anything());
  });

  it("discards this window's copy of the alert state when adopt_done is refused before the Wall mounts", async () => {
    // The source's live ring, as the sidecar's snapshot delivers it to the
    // collecting window.
    const episode = createAlertEpisode();
    const platform = fakePlatform([], {
      beforeReplay: () => setTerminalActivity("pane-a", {
        status: "ALERT_RINGING", episode, notification: { source: "OSC 9", title: "Done", body: null },
      }),
    });
    const kill = vi.spyOn(platform, "killPty");
    const host = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === "adopt_done") arrivals = [];
      return host(cmd, args);
    });
    arrivals = [payload({ terminals: { "pane-a": { serialized: "" } } } as Partial<WorkspaceTransferPayload>)];
    // No Wall handle: React never mounted the arrival before the refusal.
    initWorkspaceMoves(platform);
    await settle();
    await settle();
    expect(mocks.invoke).toHaveBeenCalledWith("adopt_done", { workspaceId: WORKSPACE_ID });
    expect(getActivitySnapshot().has("pane-a")).toBe(false);
    // The ring is the source's again, still live in the sidecar.
    expect(kill).not.toHaveBeenCalled();
  });
});

describe("a transfer's content", () => {
  it.each(['probe failed', 'Approve or decline pending Tools before moving this Workspace', 'Wait for the Tool browser to connect before moving this Workspace'])("returns a preparation refusal without retaining the close guard (%s)", async reason => {
    let rejectPrepare!: (error: Error) => void;
    registerWallHandle(stubWallHandle(WORKSPACE_ID, {
      prepareWorkspaceTransfer: () => new Promise((_, reject) => { rejectPrepare = reject; }),
    }));
    const moving = transferWorkspaceTo(WORKSPACE_ID, "ws-2");
    expect(isWorkspaceTransferPending(WORKSPACE_ID)).toBe(true);
    expect(await tearOutWorkspace(WORKSPACE_ID, { x: 0, y: 0 })).toEqual({ moved: false, reason: "Workspace is already in flight" });
    const rejected = expect(moving).resolves.toEqual({ moved: false, reason });
    rejectPrepare(new Error(reason));
    await rejected;
    expect(isWorkspaceTransferPending(WORKSPACE_ID)).toBe(false);
  });

  it.each([false, true])("preserves running-work confirmation state, unless newer replay finishes it (%s)", async finished => {
    applyTerminalSemanticEvents("pane-a", [
      { type: "commandLine", commandLine: "ascii-splash" },
      { type: "commandStart", source: "osc633_boundaries" },
    ]);
    const semanticState = snapshotTerminalState("pane-a");
    removeTerminalPaneState("pane-a");
    arrivals = [payload({ terminals: { "pane-a": { serialized: "screen", semanticState } } } as Partial<WorkspaceTransferPayload>)];
    await bootFromTearOut(fakePlatform([], { beforeReplay: () => {
      expect(countRunningSessionsIn(["pane-a"])).toBe(1);
      if (finished) applyTerminalSemanticEvents("pane-a", [{ type: "commandFinish", exitCode: 0 }]);
    } }));
    expect(countRunningSessionsIn(["pane-a"])).toBe(finished ? 0 : 1);
    expect(isPaneOscDriven("pane-a")).toBe(true);
    const state = getTerminalPaneState("pane-a");
    expect((finished ? state.lastCommand : state.currentCommand)?.rawCommandLine).toBe("ascii-splash");
  });


  it("serializes each terminal at the host's mark and hands the content over behind the invoke", async () => {
    const order: string[] = [];
    initWorkspaceMoves(fakePlatform(order, { marks: { "pane-a": 42 } }));
    registerWallHandle(stubWallHandle(WORKSPACE_ID, {
      prepareWorkspaceTransfer: async () => prepared(),
    }));

    void transferWorkspaceTo(WORKSPACE_ID, "ws-2", { x: 1, y: 1 });
    await contentSent();

    expect(order.filter((cmd) => cmd !== "take_arrivals")).toEqual(["transfer_workspace", "transfer_workspace_content"]);
    const [, args] = mocks.invoke.mock.calls.find(([cmd]) => cmd === "transfer_workspace_content")!;
    expect(args).toEqual({
      workspaceId: WORKSPACE_ID,
      content: { terminals: { "pane-a": { serialized: "", mark: 42 } } },
    });
  });

  it("writes the source's buffer ahead of the since-mark replay when it mounts the arrival", async () => {
    arrivals = [payload({
      terminals: { "pane-a": { serialized: "\u001b[1mfrom-source\u001b[0m", mark: 42, grid: { cols: 120, rows: 45 } } },
    } as Partial<WorkspaceTransferPayload>)];
    await bootFromTearOut(fakePlatform());
    expect(mocks.grids[mocks.grids.length - 1]).toMatchObject({ cols: 120, rows: 45 });
    // One write: the rebuilt buffer, then everything after the mark, in order.
    expect(mocks.writes).toContain("\u001b[1mfrom-source\u001b[0mscrollback:pane-a");
    expect(mocks.writes.filter((w) => w.includes("scrollback:pane-a"))).toHaveLength(1);
  });
});

describe("a torn-out window's boot", () => {
  it("boots from the queued payload rather than from disk", async () => {
    const order: string[] = [];
    arrivals = [payload()];
    const platform = fakePlatform(order);

    const plans = await bootFromTearOut(platform);

    expect(order.slice(0, 2)).toEqual(["take_arrivals", "adopt_ready"]);
    expect(order).toContain("adopt_done");
    expect(Object.keys(plans ?? {})).toEqual([WORKSPACE_ID]);
    // The window has no snapshot yet; its Workspace comes from the payload.
    expect(getWorkspacesSnapshot().workspaces.map((workspace) => workspace.name)).toEqual(["Deploys"]);
  });

  it("keeps the torn-out Workspace's pin", async () => {
    const pinnedPayload = payload();
    arrivals = [{ ...pinnedPayload, workspace: { ...pinnedPayload.workspace, pinned: true } }];
    await bootFromTearOut(fakePlatform());
    expect(getWorkspacesSnapshot().workspaces.map((workspace) => workspace.pinned)).toEqual([true]);
  });

  it("boots fresh without installing a refused tear-out or retaining its Sessions", async () => {
    const platform = fakePlatform();
    const kill = vi.spyOn(platform, "killPty");
    const host = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (cmd, args) => {
      if (cmd === "adopt_done") throw new Error("arrival expired");
      return host(cmd, args);
    });
    arrivals = [payload()];
    expect(await bootFromTearOut(platform)).toBeNull();
    expect(getWorkspacesSnapshot().workspaces.map((w) => w.id)).not.toContain(WORKSPACE_ID);
    expect(getWindowSnapshot().workspaces.map((w) => w.id)).not.toContain(WORKSPACE_ID);
    expect(getTerminalInstance("pane-a")).toBeNull();
    expect(kill).not.toHaveBeenCalled();
  });

  it("boots fresh, never blank, when the sole arrival cannot be resumed", async () => {
    // `planArrival` throwing into `bootstrap()` would take the whole launch
    // down before `render`. Null instead: the caller restores a fresh Window.
    vi.useFakeTimers();
    try {
      const platform = fakePlatform([], { answer: false });
      arrivals = [payload()];
      const plans = bootFromTearOut(platform);
      await vi.advanceTimersByTimeAsync(5000);

      await expect(plans).resolves.toBeNull();
      expect(mocks.invoke).toHaveBeenCalledWith("adopt_failed", expect.objectContaining({
        workspaceId: WORKSPACE_ID,
      }));
      // Nothing half-installed: the fresh restore owns the Window from here.
      expect(getWorkspacesSnapshot().workspaces.map((w) => w.name)).not.toContain("Deploys");
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns null for an ordinary window", async () => {
    const platform = fakePlatform();
    expect(await bootFromTearOut(platform)).toBeNull();
  });

  it("leaves a window with a snapshot to restore itself", async () => {
    // A drop that landed while an ordinary window was booting is mounted over
    // the restore, not instead of it.
    const platform = fakePlatform();
    arrivals = [payload()];
    (platform as unknown as { getWindowState: () => unknown }).getWindowState = () => ({
      version: 2,
      workspaces: [{ id: "saved", name: "Saved", session: { version: 4, panes: [] } }],
      activeWorkspaceId: "saved",
    });

    expect(await bootFromTearOut(platform)).toBeNull();
    expect(mocks.invoke).not.toHaveBeenCalledWith("adopt_ready", expect.anything());
  });
});

/** One scan of the strip, shared by the drop index, the caret, and the tear-out
 *  grab offset (`standalone/src/workspace-tabs.ts`). */
describe("workspaceDropTarget", () => {
  /** The store the strip renders: its order splits the tabs into groups. */
  function model(unpinned: string[], pinned: string[] = []): void {
    const workspaces = [...unpinned.map((id) => ({ id, name: id, nameIsAuto: false })),
      ...pinned.map((id) => ({ id, name: id, nameIsAuto: false, pinned: true as const }))];
    if (workspaces.length) setWorkspaces({ workspaces, activeId: workspaces[0].id });
    else resetWorkspaces();
  }

  function strip(count: number): void {
    document.body.innerHTML = "";
    model(Array.from({ length: count }, (_, index) => `w${index}`));
    for (let index = 0; index < count; index += 1) {
      const tab = document.createElement("div");
      tab.dataset.workspaceTab = `w${index}`;
      tab.getBoundingClientRect = () =>
        ({ left: index * 100, right: index * 100 + 100, width: 100, height: 24 }) as DOMRect;
      document.body.append(tab);
    }
  }

  it("inserts before the first tab whose center the drop is left of", () => {
    strip(3);
    expect(workspaceDropTarget(10).index).toBe(0);
    // Between tab 1's center (150) and tab 2's (250): it takes index 2.
    expect(workspaceDropTarget(160).index).toBe(2);
    // Past the last tab's center: appended, which is what undefined means.
    expect(workspaceDropTarget(900).index).toBeUndefined();
  });

  it("hands back the box the caret draws against, and null with no tabs", () => {
    strip(3);
    // The tab the caret goes to the left of...
    expect(workspaceDropTarget(160).rect?.left).toBe(200);
    // ...and, when appending, the last tab, whose right edge it goes after.
    expect(workspaceDropTarget(900).rect?.right).toBe(300);
    strip(0);
    expect(workspaceDropTarget(10)).toEqual({ index: undefined, rect: null, edge: "left" });
  });

  /** `unpinned` tabs, then `+`, then `pinned` tabs in their group, 100px each,
   *  in a strip ending at 1000. */
  function grouped(unpinned: number, pinned: number): void {
    document.body.innerHTML = "";
    const strip = document.createElement("div");
    strip.dataset.workspaceStrip = "";
    strip.getBoundingClientRect = () => ({ left: 0, right: 1000, width: 1000, height: 30 }) as DOMRect;
    document.body.append(strip);
    model(Array.from({ length: unpinned }, (_, index) => `u${index}`), Array.from({ length: pinned }, (_, index) => `p${index}`));
    const box = (left: number) => () => ({ left, right: left + 100, width: 100, height: 24 }) as DOMRect;
    for (let index = 0; index < unpinned; index += 1) {
      const tab = document.createElement("div");
      tab.dataset.workspaceTab = `u${index}`;
      tab.getBoundingClientRect = box(index * 100);
      document.body.append(tab);
    }
    const plus = document.createElement("button");
    plus.dataset.workspaceNew = "";
    plus.getBoundingClientRect = () => ({ left: unpinned * 100, right: unpinned * 100 + 20, width: 20, height: 20 }) as DOMRect;
    document.body.append(plus);
    const group = document.createElement("div");
    group.dataset.workspacePinnedGroup = "";
    for (let index = 0; index < pinned; index += 1) {
      const tab = document.createElement("div");
      tab.dataset.workspaceTab = `p${index}`;
      tab.getBoundingClientRect = box(unpinned * 100 + 20 + index * 100);
      group.append(tab);
    }
    document.body.append(group);
  }

  it("keeps an unpinned arrival out of the pinned group, and a pinned one out of the unpinned", () => {
    grouped(2, 2); // u0 0–100, u1 100–200, + 200–220, p0 220–320, p1 320–420
    // Over the pinned tabs, an unpinned arrival lands after the last unpinned tab.
    expect(workspaceDropTarget(400)).toMatchObject({ index: 2, rect: { right: 200 }, edge: "right" });
    expect(workspaceDropTarget(10)).toMatchObject({ index: 0, rect: { left: 0 }, edge: "left" });
    // Over the unpinned tabs, a pinned arrival lands at the pinned group's left edge.
    expect(workspaceDropTarget(10, true)).toMatchObject({ index: 2, rect: { left: 220 }, edge: "left" });
    expect(workspaceDropTarget(900, true)).toMatchObject({ index: undefined, rect: { right: 420 }, edge: "right" });
  });

  it("puts the caret at the strip's right end for the first pinned tab, and at its start for the first unpinned", () => {
    grouped(2, 0);
    expect(workspaceDropTarget(10, true)).toMatchObject({ index: undefined, rect: { right: 1000 }, edge: "right" });
    grouped(0, 2);
    expect(workspaceDropTarget(400)).toMatchObject({ index: 0, rect: { left: 0 }, edge: "left" });
  });

  it("finds one Workspace's own tab, and answers null for one not rendered", () => {
    strip(3);
    expect(workspaceTabRect("w1")?.left).toBe(100);
    expect(workspaceTabRect("gone")).toBeNull();
  });
});


it.each([true, false])('restores volatile Tool browser/dirty state (%s) without publishing it in the durable Workspace', async dirty => {
  resetToolAnnounces();
  const move = payload();
  const stable = { surfaceType: 'tool', command: 'pnpm storybook', toolRender: 'agent-browser-screencast', toolPort: 'announced' };
  move.workspace.session.panes[0] = { ...move.workspace.session.panes[0], surfaceType: 'tool', command: 'pnpm storybook' };
  move.workspace.session.lathLayout = {
    version: 1, tree: { root: { kind: 'leaf', id: 'pane-a' } },
    leafMeta: { 'pane-a': { component: 'tool', tabComponent: 'tool', title: 'Storybook', params: stable } },
  };
  const browser = { ...stable, url: 'http://localhost:6006/edited', session: 'browser-to-keep', renderMode: 'agent-browser-screencast', toolAnnouncedPort: 6006 };
  // `save` rides with it, so Save still reaches the Tool from the new window.
  const announce = { port: 6006, save: '/tok/save', name: null, key: null, dehydrate: false, persist: null };
  arrivals = [Object.assign(move, { tools: { 'pane-a': browser }, terminals: { 'pane-a': { serialized: '', toolAnnounce: announce, toolDirty: dirty } } })];
  const plans = await bootFromTearOut(fakePlatform());
  expect(plans?.[WORKSPACE_ID].restoredLathLayout).toMatchObject({ leafMeta: { 'pane-a': { params: browser } } });
  expect(getToolAnnounce('pane-a')).toEqual(announce);
  expect(getToolDirty('pane-a')).toBe(dirty);
  expect(JSON.stringify(move.workspace.session)).not.toContain('toolDirty');
  expect(move.workspace.session.lathLayout).toMatchObject({ leafMeta: { 'pane-a': { params: stable } } });
  expect(JSON.stringify(move.workspace.session)).not.toContain('browser-to-keep');
  resetToolAnnounces();
});

it('sends Tool browser bindings and explicit clean only with volatile transfer content', async () => {
  recordToolDirty('pane-a', false);
  initWorkspaceMoves(fakePlatform([], { marks: { 'pane-a': 42 } }));
  const move = { ...prepared(), tools: { 'pane-a': { surfaceType: 'tool', session: 'browser-to-keep' } } };
  registerWallHandle(stubWallHandle(WORKSPACE_ID, { prepareWorkspaceTransfer: async () => move }));
  void transferWorkspaceTo(WORKSPACE_ID, 'ws-2');
  await contentSent();
  const [, args] = mocks.invoke.mock.calls.find(([cmd]) => cmd === 'transfer_workspace_content')!;
  expect(args).toMatchObject({ content: { tools: move.tools, terminals: { 'pane-a': { toolDirty: false } } } });
  const [, persisted] = mocks.invoke.mock.calls.find(([cmd]) => cmd === 'transfer_workspace')!;
  expect(JSON.stringify(persisted)).not.toContain('browser-to-keep');
  expect(JSON.stringify(persisted)).not.toContain('toolDirty');
});
