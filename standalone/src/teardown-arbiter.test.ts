import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerWallHandle, resetWallHandles, stubWallHandle } from "dormouse-lib/components/wall/wall-handles";
import type { TauriAdapter } from "./tauri-adapter";

/**
 * The quit flow and the per-window close flow are separate machines over one
 * window, one dialog and one human. Both orderings must leave **no flow stuck
 * and every context settled** (`docs/specs/standalone.md` → "Per-window close",
 * Arbitration).
 *
 * Both real modules are loaded here — that is the point — so the mocks are the
 * union of what each one's own suite needs.
 */
const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async (_cmd: string) => undefined as unknown),
  listen: vi.fn(),
  countRunningSessions: vi.fn(() => 0),
  hasPendingUpdate: vi.fn(() => false),
  hasApprovedUpdate: vi.fn(() => false),
  installPendingUpdate: vi.fn(async () => {}),
  flushWindowSession: vi.fn(async () => {}),
  getWorkspacesSnapshot: vi.fn(() => ({ workspaces: [{ id: "w1", name: "Deploys" }], activeId: "w1" })),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("dormouse-lib/lib/terminal-registry", () => ({
  countRunningSessions: mocks.countRunningSessions,
}));


vi.mock("dormouse-lib/lib/window-session-aggregator", () => ({
  flushWindowSession: mocks.flushWindowSession,
}));
vi.mock("dormouse-lib/lib/workspace-store", () => ({
  subscribeToWorkspaces: () => () => {},
  // The chrome keyboard lease returns focus to the active Wall when released.
  getActiveWorkspaceId: () => "workspace:1",
  getWorkspacesSnapshot: mocks.getWorkspacesSnapshot,
  generateWorkspaceId: () => "workspace:9",
}));
vi.mock("./updater", () => ({
  hasPendingUpdate: mocks.hasPendingUpdate,
  hasApprovedUpdate: mocks.hasApprovedUpdate,
  installPendingUpdate: mocks.installPendingUpdate,
}));

import { initQuitFlow, setQuitConfirmGate, _resetForTesting } from "./quit";
import { initWindowClose, _resetWindowCloseForTesting } from "./window-close";
import { _resetTeardownArbiterForTesting } from "./teardown-flow";
import { getToolDirty, recordToolDirty, resetToolDirty } from "dormouse-lib/lib/tool-dirty-store";
import { decideEditorClose, getEditorClosePrompt } from "dormouse-lib/lib/tool-editor";
import {
  cancelQuit,
  getQuitConfirmIntent,
  getQuitConfirmPhase,
  openQuitConfirm,
  _resetQuitConfirmForTesting,
} from "./quit-confirm-store";

const listeners = new Map<string, (event: { payload?: unknown }) => void>();
const fire = (event: string, payload?: unknown) => listeners.get(event)?.({ payload });
const quitRequested = () => fire("dormouse://quit-requested", { requester: null });
const quitCancelled = () => fire("dormouse://quit-cancelled");
const closeRequested = () => fire("dormouse://window-close-requested");
const settle = () => new Promise((r) => setTimeout(r, 0));
const commands = () => mocks.invoke.mock.calls.map((call) => call[0]);
const count = (cmd: string) => commands().filter((name) => name === cmd).length;

function fakeAdapter(): TauriAdapter {
  return {
    captureAgentRecovery: vi.fn(async () => {}),
    requestSessionFlush: vi.fn(async () => {}),
    gracefulKillPtys: vi.fn(async () => {}),
    drainSessionSaves: vi.fn(async () => {}),
  } as unknown as TauriAdapter;
}

describe("one window, two teardown flows", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTesting();
    _resetWindowCloseForTesting();
    _resetTeardownArbiterForTesting();
    _resetQuitConfirmForTesting();
    listeners.clear();
    resetWallHandles();
    registerWallHandle(stubWallHandle("w1", {
      dirtyToolIds: () => getToolDirty("editor") === true ? ["editor"] : [],
      // Running work is what a quit counts; a close asks about the same Session.
      needsCloseConfirmation: () => mocks.countRunningSessions() > 0,
    }));
    mocks.listen.mockImplementation((event: string, cb: (e: { payload?: unknown }) => void) => {
      listeners.set(event, cb);
      return Promise.resolve(() => {});
    });
    mocks.countRunningSessions.mockReturnValue(1);
    mocks.hasPendingUpdate.mockReturnValue(false);
    mocks.hasApprovedUpdate.mockReturnValue(false);
    mocks.invoke.mockResolvedValue(undefined);
    const adapter = fakeAdapter();
    initQuitFlow(adapter);
    initWindowClose(adapter);
    setQuitConfirmGate(openQuitConfirm);
  });

  afterEach(() => {
    void decideEditorClose("cancel");
    resetToolDirty();
    resetWallHandles();
    setQuitConfirmGate(null);
    _resetTeardownArbiterForTesting();
  });

  it("ignores dirty reports from a plain terminal during quit", async () => {
    recordToolDirty("plain-terminal", true);
    quitRequested();
    await settle();
    expect(getEditorClosePrompt()).toBeNull();
    expect(getQuitConfirmPhase()).toBe("open");
    cancelQuit();
  });

  it("acks a quit, then waits for unsaved-file consent before the running-work gate", async () => {
    recordToolDirty("editor", true);
    quitRequested();
    expect(commands()).toContain("quit_ack");
    expect(getEditorClosePrompt()).not.toBeNull();
    expect(getQuitConfirmPhase()).toBeNull();
    expect(commands()).not.toContain("quit_vote");
    await decideEditorClose("cancel");
    await settle();
    expect(commands()).toContain("quit_cancel");
    expect(commands()).not.toContain("quit_vote");
  });

  it("a quit takes over an unsaved-file window-close question without leaving either flow waiting", async () => {
    recordToolDirty("editor", true);
    closeRequested();
    quitRequested();
    await settle();
    expect(commands()).toContain("window_close_cancel");
    expect(getEditorClosePrompt()).not.toBeNull();
    await decideEditorClose("discard");
    await settle();
    expect(getQuitConfirmIntent().kind).toBe("quit");
    expect(commands()).not.toContain("close_window");
    cancelQuit();
  });

  it("a refused window close leaves the quit’s unsaved-file question intact", async () => {
    recordToolDirty("editor", true);
    quitRequested();
    const pending = getEditorClosePrompt();
    closeRequested();
    await settle();
    expect(getEditorClosePrompt()).toBe(pending);
    expect(commands()).toContain("window_close_cancel");
    expect(commands()).not.toContain("quit_cancel");
    await decideEditorClose("cancel");
    await settle();
    expect(commands()).toContain("quit_cancel");
  });

  it("a quit arriving while a close is confirming takes the dialog over", async () => {
    closeRequested();
    await settle();
    expect(getQuitConfirmIntent().kind).toBe("close-window");

    quitRequested();
    await settle();

    // The close is answered rather than dropped: Rust is holding the window
    // open on a `prevent_close` waiting for exactly this.
    expect(count("window_close_cancel")).toBe(1);
    // …and the quit owns the dialog now.
    expect(getQuitConfirmPhase()).toBe("open");
    expect(getQuitConfirmIntent().kind).toBe("quit");

    // Cancelling answers the quit that took over, not the close.
    cancelQuit();
    await settle();
    expect(commands()).toContain("quit_cancel");
    // The close never proceeded.
    expect(commands()).not.toContain("close_window");
  });

  it("a close arriving while a quit is confirming is refused at once", async () => {
    quitRequested();
    await settle();
    expect(getQuitConfirmIntent().kind).toBe("quit");

    closeRequested();
    await settle();

    // Acked, then refused: the window stays and Rust's close watchdog stands
    // down. Never `quit_cancel` — one window's close does not abort the app's
    // quit on behalf of every other window.
    expect(count("window_close_ack")).toBe(1);
    expect(count("window_close_cancel")).toBe(1);
    expect(commands()).not.toContain("quit_cancel");
    // The quit's dialog is untouched, and its context is still live.
    expect(getQuitConfirmPhase()).toBe("open");
    expect(getQuitConfirmIntent().kind).toBe("quit");

    cancelQuit();
    await settle();
    expect(count("quit_cancel")).toBe(1);
  });

  it("another window's cancel drops a quit dialog and never a close one", async () => {
    closeRequested();
    await settle();
    expect(getQuitConfirmIntent().kind).toBe("close-window");

    // A quit cancelled elsewhere says nothing about this window's own close.
    quitCancelled();
    await settle();
    expect(getQuitConfirmPhase()).toBe("open");
    expect(getQuitConfirmIntent().kind).toBe("close-window");

    // …and cancelling it answers the close, not a quit.
    cancelQuit();
    await settle();
    expect(count("window_close_cancel")).toBe(1);
    expect(commands()).not.toContain("quit_cancel");
  });

  it("a quit meeting a committed close votes rather than starting a second teardown", async () => {
    mocks.countRunningSessions.mockReturnValue(0); // no dialog: the close commits
    closeRequested();
    await settle();
    expect(commands()).toContain("close_window");

    quitRequested();
    await settle();

    // Acked, so Rust's ack watchdog stands down, and voted: this window is
    // ending anyway, and a window that never votes leaves the quit machine in
    // `Voting` with no dialog for anyone to answer. Never `quit_cancel`, which
    // would abort the app's quit on behalf of a window already going away.
    expect(commands()).toContain("quit_ack");
    expect(count("quit_vote")).toBe(1);
    expect(commands()).not.toContain("quit_cancel");
    // …and it started no teardown of its own: the close owns the window.
    expect(count("close_window")).toBe(1);
  });

  it("a refused dialog always settles its context", async () => {
    // The arbiter should keep this from happening at all; the store is the
    // backstop, because an unsettled context parks its flow forever.
    quitRequested();
    await settle();
    const ctx = { confirm: vi.fn(), cancel: vi.fn() };
    openQuitConfirm(ctx, { kind: "close-window" });
    expect(ctx.cancel).toHaveBeenCalledTimes(1);
    expect(ctx.confirm).not.toHaveBeenCalled();
    // …and the standing dialog is untouched.
    expect(getQuitConfirmIntent().kind).toBe("quit");
  });
});
