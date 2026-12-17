import { deliverPtyInput } from '../../lib/src/lib/platform/pty-input-delivery';
import type { PtyInputEvent } from '../../dor/src/input-events';
import { BROWSER_PROVIDER_IDS } from 'dor-lib-common/browser-providers';
import type { BrowserRequest, BrowserResult } from '../../lib/src/lib/platform/browser-automation';
import { applyLiveToolEvents } from '../../lib/src/lib/tool-events';
import { offerProgramCopy } from '../../lib/src/lib/mouse-selection';
import type { TerminalContextRequest, TerminalContextInfo } from '../../lib/src/lib/terminal-context-types';
import { installWorkspaceRegistry } from "./workspace-registry";
import type {
  IframeProxyResult,
  OpenPort,
  PlatformAdapter,
  PtyDataDetail,
  PtyDataHandler,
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
  SpawnPtyOptions,
  WritePtyOptions,
} from "dormouse-lib/lib/platform/types";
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
import type { AlertCommand } from "dormouse-lib/host/alert-protocol";
import { normalizeExternalUri } from "dormouse-lib/lib/external-links";
import { managedVoicePortForBuild } from "./managed-voice-port";
import { launchOf, TOOL_SAVE_UNANSWERED, type MintedLaunch, type ToolLaunchRequest } from "dormouse-lib/lib/platform/tool-types";
import type { PersistedWindow } from "dormouse-lib/lib/session-types";
import { claimRecoveryCommands, windowStateSlot } from "./window-recovery";
import { coalesceCwds } from "dormouse-lib/lib/platform/coalesce-cwds";
import { nativeClipboardWriter } from "./native-clipboard";
import type { ToolEvent } from "dormouse-lib/lib/tool-events";
import { getTerminalTheme, onTerminalThemeChange } from "dormouse-lib/lib/terminal-theme";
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
import { BrowserSidecarHost } from "./browser-sidecar-host";
import { currentWindowLabel, MAIN_WINDOW_LABEL } from "./window-label";
import { IframeLeaseOrder } from '../../lib/src/lib/platform/iframe-lease-order';

const errMessage = (err: unknown): string => err instanceof Error ? err.message : String(err);

/** The `alert*` platform methods, taken from the shared client in the constructor. */
export interface BrowserSidecarAdapter extends AlertClientMethods {}

export class BrowserSidecarAdapter implements PlatformAdapter {
  readonly offersLabs = true;
  readonly reapsTools = true;
  private readonly ptyData = new PtyDataDispatch((id, chars) => this.acknowledgePtyData(id, chars));
  private exitHandlers = new Set<(detail: { id: string; exitCode: number }) => void>();
  private listHandlers = new Set<(detail: PtyListDetail) => void>();
  private replayHandlers = new Set<(detail: PtyReplayDetail) => void>();
  private markedHandlers = new Set<(detail: PtyMarkedDetail) => void>();
  private static STATE_KEY = 'dormouse.browser-sidecar.session';
  /** One `PersistedWindow` per label; `main` keeps the bare key, so a
   *  single-page run restores what it always did. */
  private static stateKey(label: string): string {
    return label === MAIN_WINDOW_LABEL ? BrowserSidecarAdapter.STATE_KEY : `${BrowserSidecarAdapter.STATE_KEY}.${label}`;
  }
  private windowSlot = windowStateSlot(localStorage, BrowserSidecarAdapter.stateKey(currentWindowLabel()), 'browser-sidecar');
  // Remote-host bridge, identical in shape to TauriAdapter's — the dev harness
  // forwards the same `burrow:*` messages over its own transport.
  private readonly burrowClient = createBurrowLinkClient({
    sendCommand: (command) => this.sendBurrowCommand(command),
    answerAsk: (askId, results) => this.sendBurrowCommand(answerAskCommand(askId, results)),
    notify: () => this.sendBurrowCommand(notifyCommand()),
  });

  readonly burrow: BurrowLink = this.burrowClient.link;

  // The sidecar's alerts, through the same client TauriAdapter uses; the dev
  // host stamps this page's `?window=` label on each command.
  private readonly alerts = createAlertClient((payload: AlertCommand) => {
    this.host.send("alert_command", { payload });
  });

  /** Iframe lease messages in order over the bridge's separate requests. */
  private readonly leaseOrder = new IframeLeaseOrder();

  constructor(private readonly host: BrowserSidecarHost) {
    Object.assign(this, this.alerts.methods);
    // See TauriAdapter: the sidecar parses and has no DOM, so it is told the
    // resolved terminal colors whenever they change.
    onTerminalThemeChange(() => this.pushThemeColors());

    // Some of these get called through detached references (e.g. the iframe
    // panel does `const createProxy = getPlatform().createIframeProxyUrl`), which
    // drops `this` and makes the internal `this.host` access throw. The VS Code
    // adapter binds for the same reason; mirror it so any call style is safe.
    this.createIframeProxyUrl = this.createIframeProxyUrl.bind(this);
    this.releaseIframeProxy = this.releaseIframeProxy.bind(this);
    this.toolControl = this.toolControl.bind(this);
  }

  async init(): Promise<void> {
    await this.host.init();
    // As TauriAdapter: a reloaded page's leases go before this page takes any.
    this.leaseOrder.reset = this.host.invoke("iframe_release_proxy", { lease: null }).catch(() => {});
    this.host.onEvent(({ event, data }) => this.handleHostEvent(event, data));
    // The SSE stream is the only way the alerts' events reach this adapter,
    // and whatever the sidecar sent while it was down is lost: `sync` has the
    // sidecar re-send this window's Sessions' state and both stores, and
    // managed voice asks for its status again.
    this.host.onReconnect(() => {
      this.alerts.sync();
      this.managedVoice?.refresh();
    });
    // A reload is a new realm under the same label; see TauriAdapter.
    this.alerts.hello();
    this.managedVoice?.refresh();
    this.installConsoleForwarder();
    // The harness's focus order, which a `dor` request naming nothing goes
    // to, as Rust's focus events feed its own.
    const focused = () => { if (document.visibilityState === "visible") this.host.send("window_focused"); };
    window.addEventListener("focus", focused);
    document.addEventListener("visibilitychange", focused);
    if (document.hasFocus()) focused();
    await installWorkspaceRegistry({
      invoke: (cmd, args) => this.host.invoke(cmd, args),
    }, this.windowSlot.read());
    // Started, not awaited — see TauriAdapter.
    this.recoveryReady = claimRecoveryCommands(
      (paneIds) => this.host.invoke<Record<string, string>>("take_recovery_commands", { paneIds }),
      this.windowSlot.read(),
      'browser-sidecar',
    ).then((commands) => { this.recoveryCommands = commands; });
  }

  private sendBurrowCommand(command: BurrowCommand): void {
    this.host.send("burrow_command", { payload: command });
  }

  async getAvailableShells(): Promise<{ name: string; path: string; args?: string[] }[]> {
    try {
      return await this.host.invoke("get_available_shells");
    } catch {
      return [];
    }
  }

  async terminalContext(request: TerminalContextRequest): Promise<TerminalContextInfo> {
    const result = await this.host.invoke<TerminalContextInfo>('pty_context', { request });
    if (result.error) throw new Error(result.error);
    return result;
  }
  spawnPty(id: string, options?: SpawnPtyOptions): void {
    this.host.send("pty_spawn", { id, options });
  }

  /** See TauriAdapter: `userInput` rides the write itself. */
  writePty(id: string, data: string, options?: WritePtyOptions): void {
    this.host.send("pty_write", { id, data, userInput: options?.userInput });
  }

  sendPtyInput(id: string, events: readonly PtyInputEvent[], signal?: AbortSignal): Promise<void> {
    return deliverPtyInput(inputId => this.host.invoke<{ delivered?: boolean; error?: string }>('pty_send_input', { id, events, inputId }), inputId => this.host.send('pty_cancel_input', { id, inputId }), signal);
  }

  resizePty(id: string, cols: number, rows: number): void {
    this.host.send("pty_resize", { id, cols, rows });
  }

  killPty(id: string): void {
    this.host.send("pty_kill", { id });
  }

  async getCwd(id: string): Promise<string | null> {
    return (await this.getCwds([id]))[id] ?? null;
  }

  /** See TauriAdapter: one round trip, one process scan, for the whole save —
   *  coalesced the same way, because the harness runs the same Walls. */
  private readonly cwdBatch = coalesceCwds(async (ids) => {
    try { return await this.host.invoke<Record<string, string | null>>("pty_get_cwds", { ids }); } catch { return {}; }
  });

  getCwds(ids: string[]): Promise<Record<string, string | null>> {
    return this.cwdBatch(ids);
  }

  /** See TauriAdapter: claimed once during `init()`, read synchronously by the
   *  cold restore. */
  private recoveryCommands: Record<string, string> = {};
  recoveryReady: Promise<void> = Promise.resolve();

  getRecoveryCommands(): Record<string, string> {
    return this.recoveryCommands;
  }

  // No `captureAgentRecovery` here. Capture is a quit-only step, and this
  // harness has no quit: a reload is a live resume over PTYs that survive it, so
  // sending `^C` to every agent would interrupt work that is still running. What
  // a reload does exercise is the claim above, against whatever the app's own
  // quit last wrote (docs/specs/standalone.md -> "Agent recovery").

  async getOpenPorts(id: string): Promise<OpenPort[]> {
    return (await this.getOpenPortsMany([id]))[id] ?? [];
  }

  /** See TauriAdapter: one round trip, one process scan, for a whole listing. */
  async getOpenPortsMany(ids: string[]): Promise<Record<string, OpenPort[]>> {
    try {
      return await this.host.invoke<Record<string, OpenPort[]>>("pty_get_open_ports_many", { ids });
    } catch { return {}; }
  }

  async readClipboardFilePaths(): Promise<string[] | null> {
    try { return await this.host.invoke("read_clipboard_file_paths"); } catch { return null; }
  }

  async readClipboardImageAsFilePath(): Promise<string | null> {
    try { return await this.host.invoke("read_clipboard_image_as_file_path"); } catch { return null; }
  }

  async readClipboardText(): Promise<string | null> {
    try { return await this.host.invoke("read_clipboard_text"); } catch { return null; }
  }

  readonly writeClipboardText = nativeClipboardWriter((command, args) => this.host.invoke(command, args));

  async gitInfo(paths: string[]): Promise<GitInfoResult> {
    // A missing result is a failure, never an empty answer: an absent key
    // means "ask again" (lib/src/lib/platform/git-types.ts).
    const result = await this.host.invoke<GitInfoResult | null>("git_info", { paths });
    if (!result) throw new Error("git_info answered nothing");
    return result;
  }

  async agentSkills(request: AgentSkillsRequest): Promise<AgentSkillStatus[]> {
    const result = await this.host.invoke<AgentSkillStatus[] | null>("agent_skills", { request });
    if (!result) throw new Error("agent_skills answered nothing");
    return result;
  }

  async toolControl(request: ToolHostRequest): Promise<ToolControlResult> {
    try {
      return await this.host.invoke("tool_control", { request });
    } catch (err) {
      return { status: "error", message: errMessage(err) };
    }
  }

  async mintToolLaunch(id: string, command: string): Promise<MintedLaunch | null> {
    return launchOf(await this.host.invoke("tool_control", { request: { op: "launch", id, command } satisfies ToolLaunchRequest }).catch(() => null));
  }

  async saveTool(request: ToolSaveRequest): Promise<ToolSaveResult> {
    try {
      return (await this.host.invoke<ToolSaveResult | null>("tool_save", { request })) ?? TOOL_SAVE_UNANSWERED;
    } catch {
      return TOOL_SAVE_UNANSWERED;
    }
  }

  async createIframeProxyUrl(targetUrl: string, lease?: string): Promise<IframeProxyResult> {
    try {
      return await this.leaseOrder.create(lease, () => this.host.invoke<IframeProxyResult>("iframe_create_proxy_url", {
        target: targetUrl,
        embedderOrigins: embedderOrigins(),
        lease: lease ?? null,
      }));
    } catch (err) {
      return { ok: false, reason: "unreachable", detail: errMessage(err) };
    }
  }

  releaseIframeProxy(lease: string): void {
    this.leaseOrder.release(lease, () => this.host.send("iframe_release_proxy", { lease }));
  }

  readonly browserProviders = BROWSER_PROVIDER_IDS;

  async browser(request: BrowserRequest): Promise<BrowserResult> {
    try {
      return await this.host.invoke<BrowserResult>("browser_request", { request });
    } catch (err) {
      return { ok: false, error: errMessage(err) };
    }
  }

  openExternal(uri: string): void {
    const normalized = normalizeExternalUri(uri);
    if (normalized) window.open(normalized, "_blank", "noopener,noreferrer");
  }

  onPtyData(handler: PtyDataHandler): void { this.ptyData.add(handler); }
  offPtyData(handler: PtyDataHandler): void { this.ptyData.delete(handler); }
  acknowledgePtyData(id: string, chars: number): void { this.host.send("pty_ack", { id, chars }); }
  onPtyExit(handler: (detail: { id: string; exitCode: number }) => void): void { this.exitHandlers.add(handler); }
  offPtyExit(handler: (detail: { id: string; exitCode: number }) => void): void { this.exitHandlers.delete(handler); }
  requestInit(requestId?: string): void {
    this.host.send("pty_request_init", { requestId: requestId ?? null });
    this.pushThemeColors();
  }
  onPtyList(handler: (detail: PtyListDetail) => void): void { this.listHandlers.add(handler); }
  offPtyList(handler: (detail: PtyListDetail) => void): void { this.listHandlers.delete(handler); }
  onPtyReplay(handler: (detail: PtyReplayDetail) => void): void { this.replayHandlers.add(handler); }
  offPtyReplay(handler: (detail: PtyReplayDetail) => void): void { this.replayHandlers.delete(handler); }
  onPtyMarked(handler: (detail: PtyMarkedDetail) => void): () => void {
    this.markedHandlers.add(handler);
    return () => { this.markedHandlers.delete(handler); };
  }
  onRequestSessionFlush(_handler: (detail: { requestId: string }) => void): void {}
  offRequestSessionFlush(_handler: (detail: { requestId: string }) => void): void {}
  notifySessionFlushComplete(_requestId: string): void {}

  // See TauriAdapter: no bare-Session slot on this host. The harness mirrors the
  // shipped persistence answer, so a reload here exercises what the app does
  // (docs/specs/transport.md -> "The governing rule").
  saveState(_state: unknown): void {}
  getState(): unknown { return null; }

  // See TauriAdapter: one `PersistedWindow` per window, in `localStorage` rather
  // than the Rust file store (docs/specs/transport.md).
  saveWindowState(snapshot: PersistedWindow): void {
    this.windowSlot.write(snapshot);
  }

  getWindowState(): PersistedWindow | null {
    return this.windowSlot.read();
  }

  readonly managedVoice = managedVoicePortForBuild((cmd, args) => this.host.invoke(cmd, args));

  private handleHostEvent(event: string, data: unknown): void {
    if (this.alerts.onEvent(event, data)) return;
    if (event === "voice:status") {
      this.managedVoice?.receiveStatus(data);
    } else if (event === "pty:data") {
      // Already parsed by the sidecar, which owns the PTY; its events arrive as
      // the two messages below (docs/specs/terminal-escapes.md).
      this.ptyData.deliver(data as PtyDataDetail);
    } else if (event === "terminal:toolEvents") {
      const payload = data as { id: string; events: ToolEvent[] };
      applyLiveToolEvents(payload.id, payload.events);
    } else if (event === "terminal:semanticEvents") {
      const { id, events } = data as { id: string; events: TerminalSemanticEvent[] };
      applyLiveTerminalSemanticEvents(id, events);
    } else if (event === "terminal:clipboardOffer") {
      const { id, text } = data as { id: string; text: string };
      offerProgramCopy(id, text);
    } else if (event === "terminal:clientInput") {
      markSessionTouched((data as { id: string }).id);
    } else if (event === "pty:exit") {
      const payload = data as { id: string; exitCode: number };
      for (const handler of this.exitHandlers) handler(payload);
    } else if (event === "pty:list") {
      for (const handler of this.listHandlers) handler(data as PtyListDetail);
    } else if (event === "pty:marked") {
      for (const handler of this.markedHandlers) handler(data as PtyMarkedDetail);
    } else if (event === "pty:replay") {
      const replay = data as PtyReplayDetail & ReplayExtras;
      const { id, data: text, requestId } = replay;
      const visibleData = parseReplay(id, text, replay);
      for (const handler of this.replayHandlers) handler({ id, data: visibleData, requestId });
    } else if (event === BURROW_RESULT_EVENT) {
      this.burrowClient.onResult(data as BurrowResult);
    } else if (event === BURROW_ASK_EVENT) {
      const ask = data as BurrowAsk;
      this.burrowClient.onAsk(ask.burrowRequestId, ask.op, ask.params);
    } else if (event === BURROW_EVENT_EVENT) {
      this.burrowClient.onEvent(data);
    } else if (event === "dor:controlRequest") {
      const payload = data as DorControlRequestPayload;
      dispatchDorControlRequest(payload, (response) => {
        this.host.send("dor_control_response", { response: { requestId: payload.requestId, ...response } });
      });
    } else if (event === "dor:controlCancel") {
      // The sidecar's control server gave up on the request: the `dor` client
      // hung up, or its own deadline fired.
      cancelDorControlRequest((data as DorControlCancelPayload).requestId);
    }
  }

  /** See TauriAdapter.pushThemeColors: the sidecar's parser answers OSC 10/11/12. */
  private pushThemeColors(): void {
    const theme = getTerminalTheme();
    this.host.send("pty_theme_colors", {
      colors: {
        foreground: theme.foreground,
        background: theme.background,
        cursor: theme.cursor,
      },
    });
  }

  private installConsoleForwarder(): void {
    const patched = window as typeof window & { __DORMOUSE_BROWSER_CONSOLE_PATCHED__?: boolean };
    if (patched.__DORMOUSE_BROWSER_CONSOLE_PATCHED__) return;
    patched.__DORMOUSE_BROWSER_CONSOLE_PATCHED__ = true;
    for (const level of ["log", "warn", "error"] as const) {
      const original = console[level].bind(console);
      console[level] = (...args: unknown[]) => {
        original(...args);
        fetch(this.host.url('/__dormouse_dev_host/console'), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ level, args: args.map((arg) => {
            try { return typeof arg === 'string' ? arg : JSON.stringify(arg); }
            catch { return String(arg); }
          }) }),
        }).catch(() => {});
      };
    }
  }

}
