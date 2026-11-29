import { describe, expect, it, onTestFinished, vi } from "vitest";

// The in-process session-flush handshake and drain wrappers on TauriAdapter are
// pure webview-side logic — they never invoke Tauri — so we only need to stub the
// Tauri modules so the adapter module imports and constructs. Mirrors the mocking
// pattern in updater.test.ts; not a full IPC harness.
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => undefined),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));
vi.mock("@tauri-apps/plugin-shell", () => ({
  open: vi.fn(async () => {}),
}));

import { invoke as rawInvoke } from "@tauri-apps/api/core";
import { open as shellOpen } from "@tauri-apps/plugin-shell";
import { listen } from "@tauri-apps/api/event";
import type { AlertStateDetail } from "dormouse-lib/lib/platform/types";
import { getTerminalPaneState } from "dormouse-lib/lib/terminal-state-store";
import { registry, type TerminalEntry } from "dormouse-lib/lib/terminal-store";
import { TauriAdapter } from "./tauri-adapter";
import tauriConf from "../src-tauri/tauri.conf.json";

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("TauriAdapter session-flush handshake", () => {
  // A minute-long bound outlasts vitest's 5 s test timeout, so only the fast path passes.
  it("resolves immediately when no flush handler is registered", async () => {
    const adapter = new TauriAdapter();
    await adapter.requestSessionFlush(60_000);
  });

  it("fans a requestId out to handlers and resolves on completion", async () => {
    const adapter = new TauriAdapter();
    let seenRequestId: string | null = null;
    const handler = (detail: { requestId: string }) => {
      seenRequestId = detail.requestId;
    };
    adapter.onRequestSessionFlush(handler);

    let resolved = false;
    void adapter.requestSessionFlush(1000).then(() => {
      resolved = true;
    });
    await tick();
    expect(seenRequestId).not.toBeNull();
    expect(resolved).toBe(false); // waits for completion

    adapter.notifySessionFlushComplete(seenRequestId!);
    await tick();
    expect(resolved).toBe(true);
    // A repeat notify (or an unknown requestId) is a harmless no-op.
    expect(() => adapter.notifySessionFlushComplete(seenRequestId!)).not.toThrow();
    expect(() => adapter.notifySessionFlushComplete("bogus")).not.toThrow();
  });

  it("resolves on timeout when a handler never completes", async () => {
    const adapter = new TauriAdapter();
    adapter.onRequestSessionFlush(() => {
      /* never calls notifySessionFlushComplete */
    });

    let resolved = false;
    void adapter.requestSessionFlush(10).then(() => {
      resolved = true;
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(resolved).toBe(true);
  });

  it("stops fanning out to a removed handler", async () => {
    const adapter = new TauriAdapter();
    const removed = vi.fn();
    const kept = (detail: { requestId: string }) => {
      adapter.notifySessionFlushComplete(detail.requestId);
    };
    adapter.onRequestSessionFlush(removed);
    adapter.onRequestSessionFlush(kept);
    adapter.offRequestSessionFlush(removed);

    await adapter.requestSessionFlush(1000);
    expect(removed).not.toHaveBeenCalled();
  });

  it("drainSessionSaves resolves immediately when the store pipeline is idle", async () => {
    const adapter = new TauriAdapter();
    await adapter.drainSessionSaves(60_000);
  });
});

describe("TauriAdapter cwd probing", () => {
  it("sends one pty_get_cwds for the Workspaces saving together", async () => {
    // Every Wall answers the quit flush with its own `getCwds`; uncoalesced,
    // N Workspaces cost N sidecar round trips and N `lsof` spawns inside them.
    const adapter = new TauriAdapter();
    vi.mocked(rawInvoke).mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd !== "pty_get_cwds") return undefined;
      const ids = (args as { ids: string[] }).ids;
      return Object.fromEntries(ids.map((id) => [id, `/cwd/${id}`]));
    });

    const [a, b] = await Promise.all([adapter.getCwds(["pane-a"]), adapter.getCwds(["pane-b"])]);

    const cwdCalls = vi.mocked(rawInvoke).mock.calls.filter(([cmd]) => cmd === "pty_get_cwds");
    expect(cwdCalls).toHaveLength(1);
    expect(cwdCalls[0][1]).toEqual({ ids: ["pane-a", "pane-b"] });
    expect(a).toEqual({ "pane-a": "/cwd/pane-a" });
    expect(b).toEqual({ "pane-b": "/cwd/pane-b" });
  });
});

describe("TauriAdapter browser requests", () => {
  it("sends every request through one browser_request, and answers a failure as a result", async () => {
    // Frames never cross this IPC: the webview takes them over the host's
    // viewer socket.
    const adapter = new TauriAdapter();
    vi.mocked(rawInvoke).mockImplementation(async (cmd: string) => (cmd === "browser_request" ? { ok: true, stream: 4321 } : undefined));
    const binding = { session: "sess" };

    const attached = await adapter.browser({ provider: "playwright", binding, op: "attach" });
    expect(attached).toEqual({ ok: true, stream: 4321 });
    expect(vi.mocked(rawInvoke).mock.calls.filter(([cmd]) => cmd.startsWith("browser_"))).toEqual([
      ["browser_request", { request: { provider: "playwright", binding, op: "attach" } }],
    ]);

    vi.mocked(rawInvoke).mockRejectedValueOnce(new Error("sidecar gone"));
    expect(await adapter.browser({ provider: "agent-browser", binding, op: "close" })).toEqual({ ok: false, error: "sidecar gone" });
  });
});

describe("TauriAdapter Tool save", () => {
  it("carries the request through tool_save and answers a lost sidecar as not saved", async () => {
    const adapter = new TauriAdapter();
    vi.mocked(rawInvoke).mockImplementation(async (cmd: string) => (cmd === "tool_save" ? { saved: false, error: "disk full", dirty: true } : undefined));
    const request = { id: "surface:1", port: 5173, path: "/tok/save" };
    expect(await adapter.saveTool(request)).toEqual({ saved: false, error: "disk full", dirty: true });
    expect(vi.mocked(rawInvoke).mock.calls.filter(([cmd]) => cmd === "tool_save")).toEqual([["tool_save", { request }]]);
    vi.mocked(rawInvoke).mockRejectedValueOnce(new Error("sidecar gone"));
    expect(await adapter.saveTool(request)).toEqual({ saved: false, error: expect.any(String) });
  });
});

describe("TauriAdapter external links", () => {
  it("revalidates every URI before the shell opens it, refusing the schemes the dialog refuses", async () => {
    const adapter = new TauriAdapter();
    vi.mocked(shellOpen).mockClear();
    for (const uri of ["ms-msdt:x", "search-ms:query=x", "javascript:alert(1)"]) {
      expect(await adapter.openExternal(uri)).toBe("Dormouse does not open this link.");
    }
    expect(shellOpen).not.toHaveBeenCalled();
    await adapter.openExternal("vscode://file/x.ts");
    await adapter.openExternal("https://example.com/");
    expect(vi.mocked(shellOpen).mock.calls).toEqual([["vscode://file/x.ts"], ["https://example.com/"]]);
  });

  it("answers the shell's refusal rather than rejecting", async () => {
    vi.mocked(shellOpen).mockRejectedValueOnce(new Error("Scope not allowed"));
    // Answered, never thrown: a caller that opens without waiting (a header's
    // system-browser button) must leave no unhandled rejection behind.
    expect(await new TauriAdapter().openExternal("https://example.com/")).toBe("Scope not allowed");
    expect(await new TauriAdapter().openExternal("https://example.com/")).toBeUndefined();
  });

  it("admits IPv6-literal web links to the shell's open scope, and no other app's link", () => {
    // The plugin wraps the configured pattern in `^…$`.
    const scope = new RegExp(`^${tauriConf.plugins.shell.open}$`);
    const admitted = ["https://example.com/", "http://[::1]:5173/", "http://[fe80::1]/x", "mailto:team@example.com"];
    expect(admitted.filter((uri) => !scope.test(uri))).toEqual([]);
    expect(["vscode://file/x.ts", "zed://file/x", "ssh://host", "file:///etc/passwd"].filter((uri) => scope.test(uri))).toEqual([]);
    expect(new TauriAdapter().opensOtherApps).toBe(false);
  });
});

describe("TauriAdapter port probing", () => {
  it("sends one pty_get_open_ports_many for a whole listing, and fails soft", async () => {
    // `dor list --ports` across Workspaces asks once for every terminal: the
    // sidecar's scan is synchronous, so one call is one pass over the process
    // and socket tables instead of one per terminal.
    const adapter = new TauriAdapter();
    const port = (value: number) => ({ family: "IPv4", address: "127.0.0.1", port: value, pid: 1 });
    vi.mocked(rawInvoke).mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd !== "pty_get_open_ports_many") return undefined;
      const ids = (args as { ids: string[] }).ids;
      return Object.fromEntries(ids.map((id, index) => [id, [port(5000 + index)]]));
    });

    expect(await adapter.getOpenPortsMany(["pane-a", "pane-b"])).toEqual({
      "pane-a": [port(5000)],
      "pane-b": [port(5001)],
    });
    const calls = vi.mocked(rawInvoke).mock.calls.filter(([cmd]) => cmd === "pty_get_open_ports_many");
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toEqual({ ids: ["pane-a", "pane-b"] });

    // A failed scan is no ports, never a rejected listing.
    vi.mocked(rawInvoke).mockRejectedValueOnce(new Error("sidecar is gone"));
    expect(await adapter.getOpenPortsMany(["pane-a"])).toEqual({});
  });
});

// docs/specs/transport.md -> "The governing rule": standalone restores window
// state, so nothing is deleted at boot and the record is claimed once.
describe("TauriAdapter window persistence", () => {
  const session = { version: 4 as const, panes: [{ id: "pane-a", title: "A", cwd: "/a", untouched: false }] };
  const windowBlob = {
    version: 2 as const,
    workspaces: [{ id: "ws-1", name: "One", nameIsAuto: false, session }],
    activeWorkspaceId: "ws-1",
  };

  /** Stub Rust with a per-command implementation and boot the adapter. */
  async function booted(impl: (cmd: string, args?: Record<string, unknown>) => unknown) {
    const invoke = vi.mocked(rawInvoke);
    invoke.mockClear();
    invoke.mockImplementation((async (cmd: string, args?: Record<string, unknown>) =>
      impl(cmd, args)) as unknown as typeof rawInvoke);
    const adapter = new TauriAdapter();
    await adapter.init();
    // `init()` starts the recovery claim without awaiting it; the boot awaits it
    // before planning (`standalone/src/main.tsx`), so do the same here.
    await adapter.recoveryReady;
    return { adapter, invoke };
  }

  it("persists, and never clears the snapshot at boot", async () => {
    const { adapter, invoke } = await booted((cmd) => (cmd === "load_session" ? JSON.stringify(windowBlob) : undefined));

    expect(adapter.getWindowState()).toEqual(windowBlob);
    expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain("clear_session");
  });

  it("starts fresh on a blob an older build wrote", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const { adapter } = await booted((cmd) => (cmd === "load_session" ? JSON.stringify({ ...windowBlob, version: 1 }) : undefined));
    expect(adapter.getWindowState()).toBeNull();
    info.mockRestore();
  });

  it("claims the recovery commands for every saved pane, before restore reads them", async () => {
    const { adapter, invoke } = await booted((cmd) => {
      if (cmd === "load_session") return JSON.stringify(windowBlob);
      if (cmd === "take_recovery_commands") return { "pane-a": "claude --continue" };
      return undefined;
    });

    expect(invoke).toHaveBeenCalledWith("take_recovery_commands", { paneIds: ["pane-a"] });
    // Synchronous by the time the cold restore asks, which is what awaiting
    // `recoveryReady` before planning buys.
    expect(adapter.getRecoveryCommands()).toEqual({ "pane-a": "claude --continue" });
  });

  it("restores without recovery when the record cannot be read", async () => {
    const { adapter } = await booted((cmd) => {
      if (cmd === "load_session") return JSON.stringify(windowBlob);
      if (cmd === "take_recovery_commands") throw new Error("sidecar gone");
      return undefined;
    });
    expect(adapter.getRecoveryCommands()).toEqual({});
  });

  it("asks for nothing when there are no saved panes", async () => {
    const { adapter, invoke } = await booted(() => undefined);
    expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain("take_recovery_commands");
    expect(adapter.getRecoveryCommands()).toEqual({});
  });

  it("captures agent recovery and proceeds when the capture fails", async () => {
    const { adapter, invoke } = await booted((cmd) => {
      if (cmd === "capture_agent_recovery") throw new Error("sidecar gone");
      return undefined;
    });
    await expect(adapter.captureAgentRecovery(1300)).resolves.toBeUndefined();
    expect(invoke).toHaveBeenCalledWith("capture_agent_recovery", { timeout: 1300 });
  });
});

// The Burrow lives in the sidecar; this is the webview's end of the bridge
// (lib/src/host/remote/service-protocol.ts). Correlation is `burrowRequestId`, never
// `requestId` — Rust swallows any sidecar line carrying the latter to resolve
// its own pending invokes.
//
// Only what this transport adds is covered here: one invoke carries everything,
// so an answer and a notify ride it as ordinary commands. The correlation,
// timeout, always-answer, and dispose rules are the shared client's
// (lib/src/host/remote/link-client.test.ts).
describe("TauriAdapter remote host link", () => {
  type Payload = { burrowRequestId: string; cmd: string; params?: unknown };

  async function bridged() {
    const handlers = new Map<string, (event: { payload: unknown }) => void>();
    vi.mocked(listen).mockImplementation((async (
      event: string,
      handler: (e: { payload: unknown }) => void,
    ) => {
      handlers.set(event, handler);
      return () => {};
    }) as unknown as typeof listen);
    const invoke = vi.mocked(rawInvoke);
    invoke.mockClear();
    invoke.mockResolvedValue(undefined);

    const adapter = new TauriAdapter();
    await adapter.init();
    invoke.mockClear();

    const sent = (): Payload[] =>
      invoke.mock.calls
        .filter(([cmd]) => cmd === "burrow_command")
        .map(([, args]) => (args as { payload: Payload }).payload);
    const deliver = (event: string, payload: unknown): void => {
      handlers.get(event)?.({ payload });
    };
    return { adapter, sent, deliver };
  }

  it("resolves a command by its burrowRequestId", async () => {
    const { adapter, sent, deliver } = await bridged();
    const pending = adapter.burrow.command("status");

    const payload = sent()[0]!;
    expect(payload.cmd).toBe("status");
    // A result for someone else's burrowRequestId must not resolve this one.
    deliver("burrow:result", { burrowRequestId: "other", result: { enrolled: false } });
    deliver("burrow:result", { burrowRequestId: payload.burrowRequestId, result: { enrolled: true } });

    expect(await pending).toEqual({ enrolled: true });
  });

  it("answers an ask from the registered responder", async () => {
    const { adapter, sent, deliver } = await bridged();
    adapter.burrow.respond("surfaceOp", (params) => [
      { ptyId: "pty-1", ...(params as Record<string, unknown>) },
    ]);

    deliver("burrow:ask", { burrowRequestId: "ask-1", op: "surfaceOp", params: { surfaceId: "s1" } });

    expect(sent()[0]).toMatchObject({
      cmd: "answer",
      params: { burrowRequestId: "ask-1", results: [{ ptyId: "pty-1", surfaceId: "s1" }] },
    });
  });

  it("fans a sidecar event out by name", async () => {
    const { adapter, deliver } = await bridged();
    const seen: unknown[] = [];
    adapter.burrow.on("pairing-queue", (data) => void seen.push(data));

    deliver("burrow:event", { name: "pairing-queue", queue: [{ clientId: "c1" }] });
    expect(seen).toEqual([{ name: "pairing-queue", queue: [{ clientId: "c1" }] }]);
  });

  it("notifies without waiting for anything", async () => {
    const { adapter, sent } = await bridged();
    adapter.burrow.notify();
    expect(sent()[0]).toMatchObject({ cmd: "notify" });
    expect(sent()[0]!.params).toBeUndefined();
  });
});

// The sidecar owns the parse (docs/specs/terminal-escapes.md → "Parsing
// location"), so this adapter forwards what it is given and never re-derives
// it. What is covered here is exactly that boundary.
// The parse boundary both sidecar adapters share is pinned once, for both, in
// `sidecar-adapters.test.ts`; what is Tauri's alone is here.
describe("TauriAdapter terminal stream", () => {
  async function listening() {
    const handlers = new Map<string, (event: { payload: unknown }) => void>();
    vi.mocked(listen).mockImplementation((async (
      event: string,
      handler: (e: { payload: unknown }) => void,
    ) => {
      handlers.set(event, handler);
      return () => {};
    }) as unknown as typeof listen);
    const invoke = vi.mocked(rawInvoke);
    invoke.mockClear();
    invoke.mockResolvedValue(undefined);

    const adapter = new TauriAdapter();
    await adapter.init();
    invoke.mockClear();

    return {
      adapter,
      invoke,
      deliver: (event: string, payload: unknown) => void handlers.get(event)?.({ payload }),
    };
  }

  it("applies the semantic and Tool events the sidecar derived, and no report", async () => {
    const { adapter, deliver, invoke } = await listening();
    const alerts: AlertStateDetail[] = [];
    adapter.onAlertState((detail) => void alerts.push(detail));
    // A live event reaches only a registered Session.
    registry.set("sem-pty", {} as TerminalEntry);
    onTestFinished(() => { registry.delete("sem-pty"); });

    deliver("terminal:semanticEvents", {
      id: "sem-pty",
      events: [
        {
          type: "cwd",
          cwd: {
            path: "/tmp/here",
            pathKind: "posix",
            isRemote: false,
            source: "osc7",
            updatedAt: 1,
          },
        },
      ],
    });
    // A report reaching this window is inert: the sidecar's manager judged it.
    deliver("terminal:toolEvents", {
      id: "sem-pty",
      events: [
        { kind: "notification", notification: { source: "OSC 9", title: null, body: "done" } },
      ],
    });

    expect(getTerminalPaneState("sem-pty").cwd?.path).toBe("/tmp/here");
    expect(alerts).toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("TauriAdapter pane webview", () => {
  async function booted(supported: boolean) {
    const handlers = new Map<string, (event: { payload: unknown }) => void>();
    vi.mocked(listen).mockImplementation((async (event: string, handler: (e: { payload: unknown }) => void) => {
      handlers.set(event, handler);
      return () => {};
    }) as unknown as typeof listen);
    const invoke = vi.mocked(rawInvoke);
    invoke.mockClear();
    invoke.mockImplementation((async (cmd: string) => {
      if (cmd === "pane_webview_supported") return supported;
      if (cmd === "pane_webview_open") throw "no window";
      if (cmd === "pane_webview_snapshot") throw "no snapshot";
      return undefined;
    }) as unknown as typeof rawInvoke);
    const adapter = new TauriAdapter();
    await adapter.init();
    return { adapter, invoke, deliver: (payload: unknown) => handlers.get("dormouse://pane-webview")?.({ payload }) };
  }

  it("offers pane webviews only where the host builds them, resetting this window's views before any opens", async () => {
    const without = await booted(false);
    expect(without.adapter.paneWebview).toBeUndefined();
    expect(without.invoke.mock.calls.map(([cmd]) => cmd)).not.toContain("pane_webview_reset");

    const { adapter, invoke } = await booted(true);
    expect(adapter.paneWebview).toBeDefined();
    expect(invoke.mock.calls.map(([cmd]) => cmd)).toContain("pane_webview_reset");
  });

  it("carries each operation as its command, answers a failed open as a result, and delivers the window's events", async () => {
    const { adapter, invoke, deliver } = await booted(true);
    const host = adapter.paneWebview!;
    invoke.mockClear();
    // One view's commands are sent one at a time, in the order they were made,
    // and another view's do not wait on them.
    let release!: () => void;
    invoke.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    host.place("s1", { x: 1, y: 2, width: 3, height: 4 });
    host.place("s1", null);
    host.focus("s2");
    await Promise.resolve();
    expect(invoke.mock.calls).toEqual([
      ["pane_webview_place", { id: "s1", rect: { x: 1, y: 2, width: 3, height: 4 } }],
      ["pane_webview_focus", { id: "s2" }],
    ]);
    release();
    host.navigate("s1", "https://example.com/");
    host.history("s1", "back");
    host.blur("s1");
    host.answer("s1", true, "typed");
    host.close("s1");
    // An open waits its turn too: one that overtook the close would be destroyed by it.
    const reopened = host.open("s1", "https://example.com/");
    await vi.waitFor(() => expect(invoke.mock.calls.slice(2)).toEqual([
      ["pane_webview_place", { id: "s1", rect: null }],
      ["pane_webview_navigate", { id: "s1", url: "https://example.com/" }],
      ["pane_webview_history", { id: "s1", dir: "back" }],
      ["pane_webview_focus", { id: null, from: "s1" }],
      ["pane_webview_answer", { id: "s1", accept: true, text: "typed" }],
      ["pane_webview_close", { id: "s1" }],
      ["pane_webview_open", { id: "s1", url: "https://example.com/" }],
    ]));
    expect(await reopened).toEqual({ ok: false, error: "no window" });
    expect(await host.snapshot("s1")).toBeNull();
    expect(invoke).toHaveBeenLastCalledWith("pane_webview_snapshot", { id: "s1" });

    const events: unknown[] = [];
    const unsubscribe = host.onEvent((event) => events.push(event));
    deliver({ id: "s1", kind: "leader" });
    unsubscribe();
    deliver({ id: "s1", kind: "pointerdown" });
    expect(events).toEqual([{ id: "s1", kind: "leader" }]);
  });
});
