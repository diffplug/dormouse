import { deliverPtyInput } from '../../lib/src/lib/platform/pty-input-delivery';
import type { PtyInputEvent } from '../../dor/src/input-events';
import { BROWSER_PROVIDER_IDS } from 'dor-lib-common/browser-providers';
import type { BrowserRequest, BrowserResult } from '../../lib/src/lib/platform/browser-automation';
import { applyLiveToolEvents } from '../../lib/src/lib/tool-events';
import { offerProgramCopy } from '../../lib/src/lib/mouse-selection';
import type { TerminalContextRequest, TerminalContextInfo } from '../../lib/src/lib/terminal-context-types';
import { invoke as rawInvoke } from "@tauri-apps/api/core";
import { IframeLeaseOrder } from '../../lib/src/lib/platform/iframe-lease-order';
import { open } from "@tauri-apps/plugin-shell";
import { coalesceCwds } from "dormouse-lib/lib/platform/coalesce-cwds";
import { nativeClipboardWriter } from "./native-clipboard";
import type {
  IframeProxyResult,
  OpenPort,
  PaneWebviewEvent,
  PaneWebviewHost,
  PaneWebviewPage,
  PlatformAdapter,
  PtyDataDetail,
  PtyDataHandler,
  PtyInfo,
  PtyListDetail,
  PtyMarkedDetail,
  PtyReplayDetail,
  BurrowLink,
  GitInfoResult,
  AgentSkillsRequest,
  AgentSkillStatus,
  ToolControlResult,
  ToolHostRequest,
  ToolSaveRequest,
  ToolSaveResult,
  SessionFlushRequest,
  SurfaceArrival,
  SpawnPtyOptions,
  WritePtyOptions,
} from "dormouse-lib/lib/platform/types";
import { managedVoicePortForBuild } from "./managed-voice-port";
import { launchOf, TOOL_SAVE_UNANSWERED, type MintedLaunch, type ToolLaunchRequest } from "dormouse-lib/lib/platform/tool-types";
import {
  answerAskCommand,
  createBurrowLinkClient,
  notifyCommand,
} from "dormouse-lib/host/remote/link-client";
import {
  BURROW_ASK_EVENT,
  BURROW_EVENT_EVENT,
  BURROW_RESULT_EVENT,
  type BurrowAsk,
  type BurrowCommand,
  type BurrowResult,
} from "dormouse-lib/host/remote/service-protocol";
import { embedderOrigins } from "dormouse-lib/lib/embedder-origins";
import { createAlertClient, type AlertClientMethods } from "dormouse-lib/host/alert-client";
import { ALERT_EVENTS, type AlertCommand } from "dormouse-lib/host/alert-protocol";
import { normalizeExternalUri } from "dormouse-lib/lib/external-links";
import type { PersistedWindow } from "dormouse-lib/lib/session-types";
import { TauriSessionStore } from "./tauri-session-store";
import { claimRecoveryCommands, windowStateSlot } from "./window-recovery";
import { listenToWindow } from "./window-label";
import { installWorkspaceRegistry } from "./workspace-registry";
import { withTimeout } from "./with-timeout";
import type { ToolEvent } from "dormouse-lib/lib/tool-events";
import { tearOutWorkspace, transferWorkspaceTo } from "./workspace-move";
import { getTerminalTheme, onTerminalThemeChange } from "dormouse-lib/lib/terminal-theme";
import { getLeaderGesture, subscribeToCommandModeGesture } from "dormouse-lib/lib/command-mode-gesture";
import { parseReplay, type ReplayExtras } from "dormouse-lib/lib/platform/replay-parse";
import { PtyDataDispatch } from "dormouse-lib/lib/pty-flow";
import type { TerminalSemanticEvent } from "dormouse-lib/lib/terminal-state";
import { applyLiveTerminalSemanticEvents } from "dormouse-lib/lib/terminal-state-store";
import { markSessionTouched } from "dormouse-lib/lib/terminal-store";
import type { DorControlCancelPayload, DorControlRequestPayload } from "dor/protocol";
import {
  cancelDorControlRequest,
  dispatchDorControlRequest,
} from "dormouse-lib/lib/platform/dor-control-dispatch";

function invoke(cmd: string, args?: Record<string, unknown>): void {
  rawInvoke(cmd, args).catch((err) =>
    console.error(`[tauri-adapter] ${cmd} failed:`, err),
  );
}

const errMessage = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

/** The `alert*` platform methods, taken from the shared client in the constructor. */
export interface TauriAdapter extends AlertClientMethods {}

/**
 * Platform adapter for the Tauri standalone app.
 *
 * Communication flow:
 *   Webview (this adapter)
 *     ↕ Tauri IPC (invoke / listen)
 *   Rust backend (src-tauri/src/lib.rs)
 *     ↕ stdin/stdout JSON messages
 *   Node.js sidecar (sidecar/main.js)
 *     ↕ node-pty
 *   Shell processes
 */
export class TauriAdapter implements PlatformAdapter {
  readonly offersLabs = true;
  readonly reapsTools = true;
  private readonly ptyData = new PtyDataDispatch((id, chars) => this.acknowledgePtyData(id, chars));
  private exitHandlers = new Set<(detail: { id: string; exitCode: number }) => void>();
  private listHandlers = new Set<(detail: PtyListDetail) => void>();
  private replayHandlers = new Set<(detail: PtyReplayDetail) => void>();
  private markedHandlers = new Set<(detail: PtyMarkedDetail) => void>();
  private static STATE_KEY = 'dormouse.session';
  private sessionStore = new TauriSessionStore();
  private windowSlot = windowStateSlot(this.sessionStore, TauriAdapter.STATE_KEY, 'tauri-adapter');
  // In-process session-flush handshake (mirrors the VS Code message-router flow
  // in vscode-ext/src/message-router.ts, but without postMessage — the Wall runs
  // in the same webview). Handlers are the frontend flush listeners; a request
  // fans out one requestId and resolves when a handler reports completion.
  private flushHandlers = new Set<(detail: SessionFlushRequest) => void>();
  private pendingFlushRequests = new Map<string, () => void>();
  private nextFlushRequestId = 0;
  // --- Remote host bridge (docs/specs/remote-api.md) ---
  //
  // The Burrow lives in the sidecar, next to the PTYs. This webview forwards its
  // console commands, answers what only it knows (pane names, xterm sizes), and
  // mirrors the pairing queue. Only the transport is this adapter's: one Rust
  // invoke carries everything, so an answer and a notify ride it as ordinary
  // commands, and correlation is `burrowRequestId` — never `requestId`, which Rust
  // swallows on any sidecar line that carries it.
  private readonly burrowClient = createBurrowLinkClient({
    sendCommand: (command) => this.sendBurrowCommand(command),
    answerAsk: (askId, results) => this.sendBurrowCommand(answerAskCommand(askId, results)),
    notify: () => this.sendBurrowCommand(notifyCommand()),
  });

  readonly burrow: BurrowLink = this.burrowClient.link;

  /** Iframe lease messages, kept in order across Rust's command threads. */
  private readonly leaseOrder = new IframeLeaseOrder();

  // --- Alerts (docs/specs/standalone.md → "Alerts") ---
  //
  // The app's one AlertManager is the sidecar's; this window is one of its
  // viewers. Every `alert*` method is one `alert_command`, which Rust stamps
  // with this window's label, and the answers come back as sidecar events.
  private readonly alerts = createAlertClient((payload: AlertCommand) => {
    invoke("alert_command", { payload });
  });

  constructor() {
    Object.assign(this, this.alerts.methods);
    // The sidecar parses, and it has no DOM to read the theme from, so push the
    // resolved colors up whenever they change (the initial push is in
    // requestInit) — mirroring VSCodeAdapter.pushThemeColors.
    onTerminalThemeChange(() => this.pushThemeColors());
    // The iframe panel calls this detached (`const createProxy = getPlatform().createIframeProxyUrl`).
    this.createIframeProxyUrl = this.createIframeProxyUrl.bind(this);
  }

  async init(): Promise<void> {
    // A page this one replaced in the window (a reload) may have left iframe
    // leases it never released; this page holds none yet. Every lease this
    // page takes waits on it, so the release reaches the sidecar first.
    this.leaseOrder.reset = rawInvoke("iframe_release_proxy", { lease: null }).catch(() => {});
    // Before the first render, which picks a `webview` Surface's renderer by it.
    const paneWebviewReady = this.initPaneWebview();
    // Registered together rather than one await after another: every `listen`
    // is an independent round trip to Rust, and serializing them puts the whole
    // set in front of the first paint.
    await Promise.all([
      // Already parsed by the sidecar, which owns the PTY: the pair arrives as
      // it is, and its events arrive as the two messages below
      // (docs/specs/terminal-escapes.md → "Parsing location").
      listenToWindow<PtyDataDetail>("pty:data", (event) => {
        const { id, data, textData } = event.payload;
        this.ptyData.deliver({ id, data, textData });
      }),

      // The PTY owner's Tool events (`ToolRunKeys`).
      listenToWindow<{ id: string; events: ToolEvent[] }>("terminal:toolEvents", (event) => {
        applyLiveToolEvents(event.payload.id, event.payload.events);
      }),

      listenToWindow<{ id: string; events: TerminalSemanticEvent[] }>("terminal:semanticEvents", (event) => {
        applyLiveTerminalSemanticEvents(event.payload.id, event.payload.events);
      }),

      // An OSC 52 write, offered to the copy editor; never the clipboard.
      listenToWindow<{ id: string; text: string }>("terminal:clipboardOffer", (event) => {
        offerProgramCopy(event.payload.id, event.payload.text);
      }),

      // A remote Client typed into this window's Session.
      listenToWindow<{ id: string }>("terminal:clientInput", (event) => {
        markSessionTouched(event.payload.id);
      }),

      listenToWindow<{ id: string; exitCode: number }>("pty:exit", (event) => {
        for (const handler of this.exitHandlers) {
          handler(event.payload);
        }
      }),

      listenToWindow<{ ptys: PtyInfo[]; requestId?: string }>("pty:list", (event) => {
        for (const handler of this.listHandlers) {
          handler(event.payload);
        }
      }),

      listenToWindow<{ id: string; data: string; requestId?: string } & ReplayExtras>("pty:replay", (event) => {
        // A replay is the whole of what a transferred pane's new window has:
        // Rust drops the gap's semantic and Tool events rather than holding
        // them (docs/specs/standalone.md → "Routing").
        const { id, data, requestId } = event.payload;
        const visibleData = parseReplay(id, data, event.payload);
        for (const handler of this.replayHandlers) {
          handler({ id, data: visibleData, requestId });
        }
      }),

      listenToWindow<PtyMarkedDetail>("pty:marked", (event) => {
        for (const handler of this.markedHandlers) handler(event.payload);
      }),

      listenToWindow<BurrowResult>(BURROW_RESULT_EVENT, (event) => {
        this.burrowClient.onResult(event.payload);
      }),

      listenToWindow<BurrowAsk>(BURROW_ASK_EVENT, (event) => {
        const ask = event.payload;
        this.burrowClient.onAsk(ask.burrowRequestId, ask.op, ask.params);
      }),

      listenToWindow<{ name?: string }>(BURROW_EVENT_EVENT, (event) => {
        this.burrowClient.onEvent(event.payload);
      }),

      listenToWindow<DorControlRequestPayload>("dor:controlRequest", (event) => {
        const payload = event.payload;
        dispatchDorControlRequest(payload, (response) => {
          rawInvoke("dor_control_response", {
            response: {
              requestId: payload.requestId,
              ...response,
            },
          }).catch((err) =>
            console.error("[tauri-adapter] dor_control_response failed:", err),
          );
        });
      }),

      // The sidecar's control server gave up on a request (the `dor` client hung
      // up, or its own deadline fired). Rust forwards it verbatim: `dor-*`
      // request ids never collide with its own `req-*` invoke ids, so the
      // pending-invoke lookup misses and the event reaches us.
      listenToWindow<DorControlCancelPayload>("dor:controlCancel", (event) => {
        cancelDorControlRequest(event.payload.requestId);
      }),

      // The sidecar's alerts: this window's Sessions' state, routed here by
      // ownership, its awaits' results, and the two stores' snapshots.
      ...ALERT_EVENTS.map((name) =>
        listenToWindow<unknown>(name, (event) => void this.alerts.onEvent(name, event.payload))),

      listenToWindow<unknown>("voice:status", (event) => this.managedVoice?.receiveStatus(event.payload)),

      listenToWindow<PaneWebviewEvent>("dormouse://pane-webview", (event) => {
        for (const listener of this.paneWebviewListeners) listener(event.payload);
      }),

      paneWebviewReady,
    ]);
    this.managedVoice?.refresh();
    // This realm is new, whether the window just opened or reloaded: the
    // engagement and awaits of the one before it are gone (same label).
    this.alerts.hello();

    await this.hydrateSessionStore();
    // Before restore too: a fresh Window mints its first Workspace id from
    // the block this reserves (docs/specs/standalone.md → "Workspace registry").
    await installWorkspaceRegistry({
      invoke: (cmd, args) => rawInvoke(cmd, args),
    }, this.windowSlot.read());
  }

  // Seed the session cache from the Rust file store before restore reads it
  // (bootstrap() awaits init() before resumeOrRestore). The Rust store is the sole
  // backing — the session blob never lives in WebKit localStorage
  // (docs/specs/standalone.md).
  private async hydrateSessionStore(): Promise<void> {
    let seed: string | null = null;
    try {
      seed = (await rawInvoke<string | null>("load_session")) ?? null;
    } catch (err) {
      console.error("[tauri-adapter] load_session failed:", err);
    }
    this.sessionStore.hydrate(seed);
    // Started here, at the same boot boundary as the session blob, but NOT
    // awaited: the claim is another sidecar round trip and `restoreWindow` is
    // the only reader (`standalone/src/window-restore.ts`).
    // `getRecoveryCommands` stays synchronous because the cold restore reads
    // it before React mounts.
    this.recoveryReady = claimRecoveryCommands(
      (paneIds) => rawInvoke<Record<string, string>>("take_recovery_commands", { paneIds }),
      this.windowSlot.read(),
      'tauri-adapter',
    ).then((commands) => { this.recoveryCommands = commands; });
  }

  async getAvailableShells(): Promise<{ name: string; path: string; args?: string[] }[]> {
    try {
      return await rawInvoke<{ name: string; path: string; args?: string[] }[]>("get_available_shells");
    } catch { return []; }
  }

  async terminalContext(request: TerminalContextRequest): Promise<TerminalContextInfo> {
    const result = await rawInvoke<TerminalContextInfo>('pty_context', { request });
    if (result.error) throw new Error(result.error);
    return result;
  }

  spawnPty(id: string, options?: SpawnPtyOptions): void {
    invoke("pty_spawn", { id, options });
  }

  /** `userInput` rides the write itself: the sidecar acknowledges it and opens
   *  the echo window before writing (docs/specs/alert.md → Engagement). */
  writePty(id: string, data: string, options?: WritePtyOptions): void {
    invoke("pty_write", { id, data, userInput: options?.userInput });
  }

  sendPtyInput(id: string, events: readonly PtyInputEvent[], signal?: AbortSignal): Promise<void> {
    return deliverPtyInput(inputId => rawInvoke<{ delivered?: boolean; error?: string }>('pty_send_input', { id, events, inputId }), inputId => invoke('pty_cancel_input', { id, inputId }), signal);
  }

  resizePty(id: string, cols: number, rows: number): void {
    invoke("pty_resize", { id, cols, rows });
  }

  killPty(id: string): void {
    invoke("pty_kill", { id });
  }

  /** Agent resume invocations captured at the last teardown, claimed once during
   *  `init()` and read synchronously by the cold restore. */
  private recoveryCommands: Record<string, string> = {};
  recoveryReady: Promise<void> = Promise.resolve();

  getRecoveryCommands(): Record<string, string> {
    return this.recoveryCommands;
  }

  /**
   * Interrupt the live PTYs so each agent prints its resume invocation, and let
   * the sidecar record what it detects. Warn-and-proceed: a quit must never wedge
   * on this (docs/specs/standalone.md -> "Agent recovery").
   */
  async captureAgentRecovery(timeoutMs: number): Promise<void> {
    try {
      await rawInvoke("capture_agent_recovery", { timeout: timeoutMs });
    } catch (err) {
      console.warn("[tauri-adapter] captureAgentRecovery failed; proceeding", err);
    }
  }

  /** docs/specs/standalone.md -> "Restart". */
  requestAppRestart(requester?: string): Promise<boolean> {
    return rawInvoke<boolean>("quit_restart", { requester });
  }

  async getCwd(id: string): Promise<string | null> {
    return (await this.getCwds([id]))[id] ?? null;
  }

  /** One sidecar round trip, and one process scan inside it, for every pane a
   *  save is about to persist — across every Workspace saving at the same
   *  moment, not just one (`coalesceCwds`). */
  private readonly cwdBatch = coalesceCwds(async (ids) => {
    try {
      return await rawInvoke<Record<string, string | null>>("pty_get_cwds", { ids });
    } catch { return {}; }
  });

  getCwds(ids: string[]): Promise<Record<string, string | null>> {
    return this.cwdBatch(ids);
  }

  /**
   * Gracefully stop this window's PTYs and wait for their exits and final
   * output (`docs/specs/transport.md` -> "Graceful shutdown").
   *
   * The target set is what this window owns, and Rust alone decides it
   * (`docs/specs/standalone.md` -> "Windows"), so a sibling's terminals are not
   * nameable from here. Warn-and-proceed, because a stalled kill must not wedge
   * a teardown; callers own the timeout (`quit.ts`, `window-close.ts`).
   */
  async gracefulKillPtys(timeoutMs: number): Promise<void> {
    try {
      await rawInvoke("pty_graceful_kill", { timeout: timeoutMs });
    } catch (err) {
      console.warn("[tauri-adapter] gracefulKillPtys failed; proceeding", err);
    }
  }

  async getOpenPorts(id: string): Promise<OpenPort[]> {
    return (await this.getOpenPortsMany([id]))[id] ?? [];
  }

  /** Every terminal of a listing in one round trip, so a `dor list --ports` that
   *  spans Workspaces costs the sidecar one process scan rather than one per
   *  terminal. Fails soft to no ports. */
  async getOpenPortsMany(ids: string[]): Promise<Record<string, OpenPort[]>> {
    try {
      return await rawInvoke<Record<string, OpenPort[]>>("pty_get_open_ports_many", { ids });
    } catch { return {}; }
  }

  async readClipboardFilePaths(): Promise<string[] | null> {
    try {
      return await rawInvoke<string[]>("read_clipboard_file_paths");
    } catch { return null; }
  }

  async readClipboardImageAsFilePath(): Promise<string | null> {
    try {
      return await rawInvoke<string | null>("read_clipboard_image_as_file_path");
    } catch { return null; }
  }

  async readClipboardText(): Promise<string | null> {
    try {
      return await rawInvoke<string>("read_clipboard_text");
    } catch { return null; }
  }

  readonly writeClipboardText = nativeClipboardWriter(rawInvoke);

  async toolControl(request: ToolHostRequest): Promise<ToolControlResult> {
    // The sidecar owns the filesystem (shared lib/src/host/tool-host.ts).
    try {
      return await rawInvoke<ToolControlResult>("tool_control", { request });
    } catch (err) {
      return { status: "error", message: errMessage(err) };
    }
  }

  async mintToolLaunch(id: string, command: string): Promise<MintedLaunch | null> {
    return launchOf(await rawInvoke("tool_control", { request: { op: "launch", id, command } satisfies ToolLaunchRequest }).catch(() => null));
  }

  async saveTool(request: ToolSaveRequest): Promise<ToolSaveResult> {
    try {
      return (await rawInvoke<ToolSaveResult | null>("tool_save", { request })) ?? TOOL_SAVE_UNANSWERED;
    } catch {
      return TOOL_SAVE_UNANSWERED;
    }
  }

  async gitInfo(paths: string[]): Promise<GitInfoResult> {
    // The sidecar runs git (shared lib/src/host/git-info.ts).
    // A missing result is a failure, never an empty answer: an absent key
    // means "ask again" (lib/src/lib/platform/git-types.ts).
    const result = await rawInvoke<GitInfoResult | null>("git_info", { paths });
    if (!result) throw new Error("git_info answered nothing");
    return result;
  }

  async agentSkills(request: AgentSkillsRequest): Promise<AgentSkillStatus[]> {
    // The sidecar reads and writes (shared lib/src/host/agent-skills.ts).
    const result = await rawInvoke<AgentSkillStatus[] | null>("agent_skills", { request });
    if (!result) throw new Error("agent_skills answered nothing");
    return result;
  }

  async createIframeProxyUrl(targetUrl: string, lease?: string): Promise<IframeProxyResult> {
    // The sidecar stands up the loopback proxy and serves the bytes (shared
    // lib/src/host/iframe-proxy.ts). On failure, report unreachable so the panel
    // shows a hint rather than a never-loading frame.
    try {
      // The webview's ancestor chain decides who may frame the proxy and where
      // its shim may post; only this realm can read it.
      return await this.leaseOrder.create(lease, () => rawInvoke<IframeProxyResult>("iframe_create_proxy_url", {
        target: targetUrl,
        embedderOrigins: embedderOrigins(),
        lease: lease ?? null,
      }));
    } catch (err) {
      return { ok: false, reason: "unreachable", detail: errMessage(err) };
    }
  }

  releaseIframeProxy(lease: string): void {
    this.leaseOrder.release(lease, () => void rawInvoke("iframe_release_proxy", { lease }).catch(() => {}));
  }

  // --- pane webviews (docs/specs/webview-pane.md) ---

  paneWebview?: PaneWebviewHost;
  private readonly paneWebviewListeners = new Set<(event: PaneWebviewEvent) => void>();

  /** Offer pane webviews where the host builds them, once a page this one
   *  replaced (a reload) has had every view it left destroyed. */
  private async initPaneWebview(): Promise<void> {
    try {
      if (!await rawInvoke<boolean>("pane_webview_supported")) return;
      await rawInvoke("pane_webview_reset");
    } catch (err) {
      console.error("[tauri-adapter] pane webviews unavailable:", err);
      return;
    }
    // The host watches a focused view's keys for the gesture itself.
    const sendGesture = () => {
      rawInvoke("pane_webview_leader_gesture", { gesture: getLeaderGesture() })
        .catch((err) => console.error("[tauri-adapter] pane_webview_leader_gesture failed:", err));
    };
    sendGesture();
    subscribeToCommandModeGesture(sendGesture);
    // One view's commands go out one at a time: WebView2 delivers invokes
    // sent together out of order, and a hide that overtook its show would
    // leave the view up, as an open that overtook a close would lose it. A
    // still is no part of that order, so that hiding never waits on one.
    const last = new Map<string, Promise<void>>();
    const inOrder = <T>(id: string, cmd: string, args: Record<string, unknown>): Promise<T> => {
      const answer = (last.get(id) ?? Promise.resolve()).then(() => rawInvoke<T>(cmd, args));
      const done = answer.then(() => {}, () => {});
      last.set(id, done);
      void done.then(() => { if (last.get(id) === done) last.delete(id); });
      return answer;
    };
    const send = (id: string, cmd: string, args: Record<string, unknown>): void => {
      inOrder(id, cmd, args).catch((err) => console.error(`[tauri-adapter] ${cmd} failed:`, err));
    };
    this.paneWebview = {
      open: async (id, url) => {
        try {
          return { ok: true, page: await inOrder<PaneWebviewPage>(id, "pane_webview_open", { id, url }) };
        } catch (err) {
          return { ok: false, error: errMessage(err) };
        }
      },
      place: (id, rect) => send(id, "pane_webview_place", { id, rect }),
      navigate: (id, url) => send(id, "pane_webview_navigate", { id, url }),
      history: (id, dir) => send(id, "pane_webview_history", { id, dir }),
      focus: (id) => send(id, "pane_webview_focus", { id }),
      blur: (id) => send(id, "pane_webview_focus", { id: null, from: id }),
      close: (id) => send(id, "pane_webview_close", { id }),
      answer: (id, accept, text) => send(id, "pane_webview_answer", { id, accept, text }),
      snapshot: (id) => rawInvoke<string>("pane_webview_snapshot", { id }).catch(() => null),
      onEvent: (listener) => {
        this.paneWebviewListeners.add(listener);
        return () => { this.paneWebviewListeners.delete(listener); };
      },
    };
  }

  // --- browser automation (docs/specs/dor-browser.md → "Browser Host").
  // One Rust command forwards every request to the sidecar's shared host;
  // frames reach the webview over the host's viewer socket, never this IPC. ---

  readonly browserProviders = BROWSER_PROVIDER_IDS;

  async browser(request: BrowserRequest): Promise<BrowserResult> {
    try {
      return await rawInvoke<BrowserResult>("browser_request", { request });
    } catch (err) {
      return { ok: false, error: errMessage(err) };
    }
  }

  // The shell plugin's `open` scope (`plugins.shell.open` in tauri.conf.json)
  // admits only web, `mailto:`, and `tel:` links.
  readonly opensOtherApps = false as const;

  openExternal(uri: string): Promise<string | undefined> {
    const normalized = normalizeExternalUri(uri);
    if (!normalized) return Promise.resolve("Dormouse does not open this link.");
    return open(normalized).then(() => undefined, errMessage);
  }

  onPtyData(handler: PtyDataHandler): void {
    this.ptyData.add(handler);
  }

  offPtyData(handler: PtyDataHandler): void {
    this.ptyData.delete(handler);
  }

  /** One `pty_ack` per batch the dispatch collects; Rust forwards it as `pty:ack`
   *  (docs/specs/transport.md -> "Output flow control"). */
  acknowledgePtyData(id: string, chars: number): void {
    invoke("pty_ack", { id, chars });
  }

  onPtyExit(handler: (detail: { id: string; exitCode: number }) => void): void {
    this.exitHandlers.add(handler);
  }

  offPtyExit(handler: (detail: { id: string; exitCode: number }) => void): void {
    this.exitHandlers.delete(handler);
  }

  requestInit(requestId?: string): void {
    // The token rides through to the sidecar's `list`, which echoes it on the
    // answer: one window can have a boot collection and an arriving Workspace's
    // outstanding at once (docs/specs/transport.md -> "Reconnection").
    invoke("pty_request_init", { requestId: requestId ?? null });
    this.pushThemeColors();
  }

  /** Send the resolved terminal theme colors to the sidecar so its parser can
   *  answer OSC 10/11/12 color queries (it has no DOM of its own). */
  private pushThemeColors(): void {
    const theme = getTerminalTheme();
    invoke("pty_theme_colors", {
      colors: {
        foreground: theme.foreground,
        background: theme.background,
        cursor: theme.cursor,
      },
    });
  }

  onPtyList(handler: (detail: PtyListDetail) => void): void {
    this.listHandlers.add(handler);
  }

  offPtyList(handler: (detail: PtyListDetail) => void): void {
    this.listHandlers.delete(handler);
  }

  onPtyReplay(handler: (detail: PtyReplayDetail) => void): void {
    this.replayHandlers.add(handler);
  }

  reopenClosedWindow(newerThan: number): Promise<boolean> {
    return rawInvoke<boolean>("reopen_closed_window", { newerThan });
  }

  /** `dor workspace move` between windows: the same transfer the strip's drag
   *  runs, with no pointer to place the tab by (docs/specs/standalone.md →
   *  Transfer). Settles as the transaction does: resolved once the target has
   *  adopted the Workspace, rejected with the host's reason when it was handed
   *  back. */
  async transferWorkspace(workspaceId: string, toWindow: string, options: { index?: number; surfaceArrival?: SurfaceArrival } = {}): Promise<void> {
    // A torn-out window has one tab, so an index names no slot there.
    const outcome = toWindow === "new"
      ? await tearOutWorkspace(workspaceId, { x: 0, y: 0 })
      : await transferWorkspaceTo(workspaceId, toWindow, undefined, options.index, [], options.surfaceArrival);
    if (!outcome.moved) throw new Error(outcome.reason);
  }

  onPtyMarked(handler: (detail: PtyMarkedDetail) => void): () => void {
    this.markedHandlers.add(handler);
    return () => { this.markedHandlers.delete(handler); };
  }

  offPtyReplay(handler: (detail: PtyReplayDetail) => void): void {
    this.replayHandlers.delete(handler);
  }

  onRequestSessionFlush(handler: (detail: SessionFlushRequest) => void): void {
    this.flushHandlers.add(handler);
  }

  offRequestSessionFlush(handler: (detail: SessionFlushRequest) => void): void {
    this.flushHandlers.delete(handler);
  }

  notifySessionFlushComplete(requestId: string): void {
    const resolve = this.pendingFlushRequests.get(requestId);
    if (!resolve) return;
    this.pendingFlushRequests.delete(requestId);
    resolve();
  }

  // Ask the frontend to flush its debounced/heartbeat session save now and report
  // back. Resolves when a handler notifies completion for this requestId, or when
  // the bounded wait elapses — quit must never wedge on a stalled flush. If no
  // handler is registered (quit during boot, before the Wall mounts), resolve
  // immediately: there is nothing queued to flush. Called by the quit
  // orchestrator; pairs with drainSessionSaves to await the resulting Rust write.
  requestSessionFlush(timeoutMs: number, options: { probeCwd?: boolean } = {}): Promise<void> {
    if (this.flushHandlers.size === 0) return Promise.resolve();
    const requestId = `flush-${++this.nextFlushRequestId}`;
    return new Promise<void>((resolve) => {
      this.pendingFlushRequests.set(requestId, resolve);
      // Timeout is a synthetic completion; a stale timer after a real completion
      // hits notify's map-miss guard. Fan out after registering so a synchronous
      // completion still finds the entry (first notify wins — `WorkspaceWindow`
      // answers once for all of its Walls).
      setTimeout(() => this.notifySessionFlushComplete(requestId), timeoutMs);
      for (const handler of this.flushHandlers) handler({ requestId, ...options });
    });
  }

  // Await the session store's in-flight/pending save_session pipeline (the Rust
  // temp+fsync+rename that actually reaches disk). Bounded: on timeout resolve
  // anyway rather than wedge quit.
  drainSessionSaves(timeoutMs: number): Promise<void> {
    return withTimeout(
      this.sessionStore.drain(),
      timeoutMs,
      "[tauri-adapter] drainSessionSaves timed out; proceeding with quit",
    );
  }

  private sendBurrowCommand(command: BurrowCommand): void {
    rawInvoke("burrow_command", { payload: command }).catch((err) =>
      console.error("[tauri-adapter] burrow_command failed:", err),
    );
  }

  // --- State persistence ---

  // No bare-Session slot on this host: the stored blob is a Window, and
  // standalone boots per Workspace so nothing shared ever reaches these
  // (`standalone/src/main.tsx`). The pair below is the real one.
  saveState(_state: unknown): void {}
  getState(): unknown { return null; }

  /** The aggregator's writer: one `PersistedWindow` per window
   *  (`docs/specs/transport.md` -> "Persisted session types"). */
  saveWindowState(snapshot: PersistedWindow): void {
    this.windowSlot.write(snapshot);
  }

  getWindowState(): PersistedWindow | null {
    return this.windowSlot.read();
  }

  readonly managedVoice = managedVoicePortForBuild(rawInvoke);

}
