import { deliverPtyInput } from './pty-input-delivery';
import { SEND_INPUT_TIMEOUT_MS, type PtyInputEvent } from '../../../../dor/src/input-events';
import { BROWSER_PROVIDER_IDS } from 'dor-lib-common/browser-providers';
import { BROWSER_REQUEST_TIMEOUT_MS, type BrowserRequest, type BrowserResult } from './browser-automation';
import { applyLiveToolEvents } from '../tool-events';
import { offerProgramCopy } from '../mouse-selection';
import type { TerminalContextRequest, TerminalContextInfo } from '../terminal-context-types';
import type { AgentSkillsRequest, AgentSkillStatus, IframeProxyResult, OpenPort, PlatformAdapter, PtyDataHandler, PtyInfo, BurrowLink, SpawnPtyOptions, ToolControlResult, ToolHostRequest, ToolSaveRequest, ToolSaveResult, WritePtyOptions } from './types';
import { launchOf, TOOL_SAVE_BRIDGE_TIMEOUT_MS, TOOL_SAVE_UNANSWERED, type MintedLaunch, type ToolLaunchRequest } from './tool-types';
import { openPortRequestTimeoutMs, SURFACE_ID_RESERVE_TIMEOUT_MS, TERMINAL_CONTEXT_TIMEOUT_MS } from './types';
import { createBurrowLinkClient } from '../../host/remote/link-client';
import { createAlertClient, type AlertClientMethods } from '../../host/alert-client';
import { isAlertEvent } from '../../host/alert-protocol';
import { readInjectedRecoveryCommands } from '../vscode-recovery-global';
import { readInjectedManagedVoice } from '../vscode-managed-voice-global';
import { createManagedVoicePortClient, type ManagedVoicePortClient } from './managed-voice-port';
import { MANAGED_VOICE_REQUEST_TIMEOUT_MS } from './managed-voice-types';
import { setDefaultShellOpts } from '../shell-defaults';
import { setHostShown } from '../host-shown';
import { embedderOrigins } from '../embedder-origins';
import {
  applyLiveTerminalSemanticEvents,
} from '../terminal-state-store';
import { markSessionTouched } from '../terminal-store';
import { installSurfaceIdPool, maxSurfaceNumber } from '../surface-ids';
import { readPersistedSession } from '../session-types';
import { getTerminalTheme, onTerminalThemeChange } from '../terminal-theme';
import { HOST_MESSAGE_TOKEN_FIELD, isHostMessage, readHostMessageToken } from '../vscode-message-token';
import { parseReplay } from './replay-parse';
import { cancelDorControlRequest, dispatchDorControlRequest } from './dor-control-dispatch';
import type { VSCodeWorkbenchCommand } from '../vscode-keybindings';
import { PtyDataDispatch } from '../pty-flow';
import { coalesceCwds } from './coalesce-cwds';

/**
 * What `awaitHostReply` settles with when its caller's own deadline fired and
 * the listener was detached. A distinct sentinel rather than `null`, so a host
 * reply whose extracted value is legitimately `null` stays distinguishable from
 * "no reply came".
 */
const DETACHED = Symbol('detached');

/** How long a `voice:command` waits for the extension host: past its own request bound. */
const MANAGED_VOICE_COMMAND_TIMEOUT_MS = MANAGED_VOICE_REQUEST_TIMEOUT_MS + 5_000;

/** The `alert*` platform methods, taken from the shared client in the constructor. */
export interface VSCodeAdapter extends AlertClientMethods {}

export class VSCodeAdapter implements PlatformAdapter {
  readonly reapsTools = true;
  // VS Code owns the theme here: it provides --vscode-* itself and has its own
  // theme UI, so Dormouse hides the Settings dialog's Theme row.
  readonly hostOwnsTheme = true;
  // Same for the shell: VS Code's native `dormouse.selectShell` QuickPick owns
  // shell selection there, so the Settings dialog hides its Shell row.
  readonly hostOwnsShells = true;
  // And updates: the Marketplace installs them, so Settings → Network shows
  // that instead of an update check.
  readonly hostOwnsUpdates = true;
  private vscode: ReturnType<typeof acquireVsCodeApi>;
  private hostState: unknown = (globalThis as typeof globalThis & { __DORMOUSE_HOST_STATE__?: unknown }).__DORMOUSE_HOST_STATE__ ?? null;
  // Captured once, at construction, from the global the extension host injects
  // at webview boot — so a later same-document write can't move the goalposts.
  // Every `message` listener below checks it before reading anything else.
  private readonly hostMessageToken = readHostMessageToken();
  private readonly ptyData = new PtyDataDispatch((id, chars) => this.acknowledgePtyData(id, chars));
  private exitHandlers = new Set<(detail: { id: string; exitCode: number }) => void>();
  private listHandlers = new Set<(detail: { ptys: PtyInfo[] }) => void>();
  private replayHandlers = new Set<(detail: { id: string; data: string }) => void>();
  private flushRequestHandlers = new Set<(detail: { requestId: string }) => void>();
  // The alerts live in the extension host (`lib/src/host/alert-host.ts`); this
  // webview is one of their viewers, through the client every host shares.
  private readonly alerts = createAlertClient((command) => this.vscode.postMessage({ type: 'alert:command', command }));
  // --- Remote host bridge (docs/specs/remote-api.md) ---
  //
  // The Burrow lives in the extension host, next to the PTYs, in whichever VS
  // Code window won the bind-as-lease. This webview forwards its console
  // commands, answers what only it knows (pane names, xterm sizes), and mirrors
  // the pairing queue. Everything but the three postMessage shapes below is the
  // shared client's (lib/src/host/remote/link-client.ts).
  private readonly burrowClient = createBurrowLinkClient({
    sendCommand: (payload) => this.vscode.postMessage({ type: 'burrow:command', payload }),
    // An ask arrives as `peer:ask` and is answered on the same pair, which the
    // extension host's fan-out settles by `requestId`.
    answerAsk: (requestId, results) =>
      this.vscode.postMessage({ type: 'peer:answer', requestId, results }),
    notify: () => this.vscode.postMessage({ type: 'peer:notify' }),
  });

  readonly burrow: BurrowLink = this.burrowClient.link;

  // Managed voice lives in this window's extension host, beside the token it
  // keeps (`vscode-ext/src/managed-voice.ts`); this webview plays what it
  // fetches. Present only in a Hosted build, which the host says at boot.
  readonly managedVoice: ManagedVoicePortClient | undefined = readInjectedManagedVoice()
    ? createManagedVoicePortClient((payload) =>
        this.requestResponse('voice:command', 'voice:result', { payload }, (msg) => msg.result, MANAGED_VOICE_COMMAND_TIMEOUT_MS),
      )
    : undefined;

  constructor() {
    this.vscode = acquireVsCodeApi();
    Object.assign(this, this.alerts.methods);

    // Called through a detached reference, which would otherwise drop `this`
    // and throw on the internal `requestResponse`.
    this.createIframeProxyUrl = this.createIframeProxyUrl.bind(this);
    this.releaseIframeProxy = this.releaseIframeProxy.bind(this);

    // Seed the default shell from the extension-injected global so that
    // the first terminal on startup (which spawns synchronously on Wall
    // mount) picks up the selected shell, not the platform default.
    const injectedShell = (globalThis as typeof globalThis & {
      __DORMOUSE_SELECTED_SHELL__?: { shell?: string; args?: string[] } | null;
    }).__DORMOUSE_SELECTED_SHELL__;
    if (injectedShell?.shell) {
      setDefaultShellOpts({ shell: injectedShell.shell, args: injectedShell.args });
    }

    // The extension-host parser has no DOM, so it can't read the theme to answer
    // OSC 10/11/12 color queries. Push the resolved colors up whenever the theme
    // changes (initial push happens in requestInit) so it can — matching the
    // standalone frontend adapter. See docs/specs/vscode.md -> "OSC color query answering".
    onTerminalThemeChange(() => this.pushThemeColors());

    window.addEventListener('message', (event: MessageEvent) => {
      // Authenticate the sender before looking at `type` at all — see
      // ../vscode-message-token.ts.
      if (!isHostMessage(event.data, this.hostMessageToken)) return;
      const msg = event.data;
      if (!msg.type) return;

      if (msg.type === 'pty:data') {
        this.ptyData.deliver({ id: msg.id, data: msg.data, textData: msg.textData });
      } else if (msg.type === 'pty:exit') {
        for (const handler of this.exitHandlers) {
          handler({ id: msg.id, exitCode: msg.exitCode });
        }
      } else if (msg.type === 'pty:list') {
        for (const handler of this.listHandlers) {
          handler({ ptys: msg.ptys });
        }
      } else if (msg.type === 'pty:replay') {
        // The replay report filter catches the reply a declined colour query
        // provokes — a backstop, not the contract.
        const data = parseReplay(msg.id, msg.data, msg);
        for (const handler of this.replayHandlers) {
          handler({ id: msg.id, data });
        }
      } else if (msg.type === 'terminal:toolEvents') {
        applyLiveToolEvents(msg.id, msg.events ?? []);
      } else if (msg.type === 'terminal:semanticEvents') {
        applyLiveTerminalSemanticEvents(msg.id, msg.events ?? []);
      } else if (msg.type === 'terminal:clipboardOffer') {
        if (typeof msg.text === 'string') offerProgramCopy(msg.id, msg.text);
      } else if (msg.type === 'terminal:clientInput') {
        markSessionTouched(msg.id);
      } else if (msg.type === 'dormouse:flushSessionSave') {
        for (const handler of this.flushRequestHandlers) {
          handler({ requestId: msg.requestId });
        }
      } else if (isAlertEvent(msg.type)) {
        const { type, [HOST_MESSAGE_TOKEN_FIELD]: _token, ...data } = msg;
        this.alerts.onEvent(type, data);
      } else if (msg.type === 'dormouse:newTerminal') {
        window.dispatchEvent(new CustomEvent('dormouse:new-terminal', {
          detail: {
            shell: msg.shell,
            args: msg.args,
            name: msg.name,
            replaceUntouched: msg.replaceUntouched,
            announce: msg.announce,
          },
        }));
      } else if (msg.type === 'dormouse:selectedShell') {
        setDefaultShellOpts(msg.shell ? { shell: msg.shell, args: msg.args } : null);
      } else if (msg.type === 'dormouse:shown') {
        setHostShown(msg.shown !== false);
      } else if (msg.type === 'dormouse:openThemeDebugger') {
        window.dispatchEvent(new CustomEvent('dormouse:openThemeDebugger'));
      } else if (msg.type === 'dor:controlRequest') {
        dispatchDorControlRequest(msg, (response) => {
          this.vscode.postMessage({
            type: 'dor:controlResponse',
            requestId: msg.requestId,
            ...response,
          });
        });
      } else if (msg.type === 'dor:controlCancel') {
        cancelDorControlRequest(msg.requestId);
      } else if (msg.type === 'peer:ask') {
        this.burrowClient.onAsk(msg.requestId, msg.op, msg.params);
      } else if (msg.type === 'burrow:result') {
        this.burrowClient.onResult(msg.payload);
      } else if (msg.type === 'burrow:event') {
        this.burrowClient.onEvent(msg.payload);
      } else if (msg.type === 'voice:status') {
        this.managedVoice?.receiveStatus(msg.status);
      }
    });
    // The `voice:status` listener above is live, so the first ask cannot miss a broadcast.
    this.managedVoice?.refresh();
  }

  private nextRequestId = 0;

  /**
   * Send a request and wait for a matching response.
   * Uses a unique requestId to avoid collisions when multiple concurrent
   * requests target the same PTY ID.
   */
  private requestResponse<T>(requestType: string, responseType: string, data: Record<string, unknown>, extract: (msg: any) => T, timeoutMs = 1000): Promise<T | null> {
    const requestId = `req-${++this.nextRequestId}`;
    const reply = this.awaitHostReply(responseType, requestId, extract);
    return new Promise((resolve) => {
      const timeout = setTimeout(() => reply.detach(), timeoutMs);
      void reply.promise.then((value) => {
        clearTimeout(timeout);
        resolve(value === DETACHED ? null : value);
      });
      this.vscode.postMessage({ type: requestType, ...data, requestId });
    });
  }

  /**
   * One-shot listener for the host reply correlated by `requestId`. `detach`
   * stops listening and settles the promise with `DETACHED` (a caller's own
   * deadline fired). It settles rather than simply going quiet because a
   * promise that can never resolve keeps every `.then` closure registered on it
   * alive for the life of the webview.
   */
  private awaitHostReply<T>(responseType: string, requestId: string, extract: (msg: any) => T): { promise: Promise<T | typeof DETACHED>; detach(): void } {
    let handler: ((event: MessageEvent) => void) | null = null;
    let settle: ((value: T | typeof DETACHED) => void) | null = null;
    const detach = (): void => {
      if (!handler) return;
      window.removeEventListener('message', handler);
      handler = null;
      settle?.(DETACHED);
    };
    const promise = new Promise<T | typeof DETACHED>((resolve) => {
      settle = resolve;
      handler = (event: MessageEvent) => {
        // Same guard as the main listener: a request/response reply carries
        // host-supplied data (a proxy URL, scrollback, clipboard contents), and
        // a forged one racing the real reply would win on first match.
        if (!isHostMessage(event.data, this.hostMessageToken)) return;
        const msg = event.data;
        if (msg.type !== responseType || msg.requestId !== requestId) return;
        // The real reply is the answer, so drop the `DETACHED` fallback before
        // unhooking — otherwise `detach` would settle the promise first and win.
        settle = null;
        detach();
        resolve(extract(msg));
      };
      window.addEventListener('message', handler);
    });
    return { promise, detach };
  }

  /** Mint Surface ids from the extension host's counter, above every id this
   *  webview restored (docs/specs/vscode.md → "Surface id minting"). Every
   *  reservation, the first and each refill, waits out the host's bound. */
  async init(): Promise<void> {
    const restored = readPersistedSession(this.getState());
    await installSurfaceIdPool(async (count, floor) => {
      const ids = await this.requestResponse(
        'surface:reserveIds', 'surface:reservedIds', { count, floor }, (msg) => msg.ids as string[], SURFACE_ID_RESERVE_TIMEOUT_MS,
      );
      if (!ids) throw new Error('the extension host did not answer');
      return ids;
    }, maxSurfaceNumber(restored ? [restored] : []));
  }

  /** The extension host owns shell selection here; the webview never lists shells. */
  async getAvailableShells(): Promise<{ name: string; path: string; args?: string[] }[]> {
    return [];
  }

  async terminalContext(request: TerminalContextRequest): Promise<TerminalContextInfo> {
    const result = await this.requestResponse<TerminalContextInfo>(
      'pty:context', 'pty:contextResult', { request }, (msg) => msg.result,
      TERMINAL_CONTEXT_TIMEOUT_MS,
    );
    if (!result) throw new Error('The extension host did not answer');
    if (result.error) throw new Error(result.error);
    return result;
  }

  spawnPty(id: string, options?: SpawnPtyOptions): void {
    this.vscode.postMessage({ type: 'pty:spawn', id, options });
  }

  writePty(id: string, data: string, options?: WritePtyOptions): void {
    this.vscode.postMessage({ type: 'pty:input', id, data, userInput: options?.userInput });
  }

  sendPtyInput(id: string, events: readonly PtyInputEvent[], signal?: AbortSignal): Promise<void> {
    return deliverPtyInput(inputId => this.requestResponse<{ delivered?: boolean; error?: string }>('pty:sendInput', 'pty:inputDone', { id, events, inputId }, msg => msg, SEND_INPUT_TIMEOUT_MS), inputId => this.vscode.postMessage({ type: 'pty:cancelInput', id, inputId }), signal);
  }

  resizePty(id: string, cols: number, rows: number): void {
    this.vscode.postMessage({ type: 'pty:resize', id, cols, rows });
  }

  killPty(id: string): void {
    this.vscode.postMessage({ type: 'pty:kill', id });
  }

  async getCwd(id: string): Promise<string | null> {
    return (await this.getCwds([id]))[id] ?? null;
  }

  /** One round trip and one pty-host scan for every pane a save probes —
   *  across every save landing at the same moment (`coalesceCwds`). */
  private readonly cwdBatch = coalesceCwds(async (ids) => {
    const result = await this.requestResponse<Record<string, string | null>>(
      'pty:getCwds', 'pty:cwds', { ids },
      (msg) => msg.cwds as Record<string, string | null>,
      // Past the extension host's own 2 s bound, so its answer arrives first.
      2500,
    );
    return result ?? {};
  });

  getCwds(ids: string[]): Promise<Record<string, string | null>> {
    return this.cwdBatch(ids);
  }

  async getOpenPorts(id: string): Promise<OpenPort[]> {
    return (await this.getOpenPortsMany([id]))[id] ?? [];
  }

  async getOpenPortsMany(ids: string[]): Promise<Record<string, OpenPort[]>> {
    const result = await this.requestResponse<Record<string, OpenPort[]>>(
      'pty:getOpenPortsMany', 'pty:openPortsMany', { ids },
      (msg) => msg.ports as Record<string, OpenPort[]>,
      openPortRequestTimeoutMs(ids.length, 2),
    );
    return result ?? {};
  }

  readClipboardFilePaths(): Promise<string[] | null> {
    return this.requestResponse<string[] | null>(
      'clipboard:readFiles', 'clipboard:files', {},
      (msg) => msg.paths,
      5000,
    );
  }

  readClipboardImageAsFilePath(): Promise<string | null> {
    return this.requestResponse<string | null>(
      'clipboard:readImage', 'clipboard:image', {},
      (msg) => msg.path,
      10000,
    );
  }

  async writeClipboardText(text: string): Promise<void> {
    const reply = await this.requestResponse<{ error?: string }>(
      'clipboard:writeText', 'clipboard:written', { text },
      (msg) => msg,
      5000,
    );
    if (!reply) throw new Error('clipboard:writeText timed out');
    if (reply.error) throw new Error(reply.error);
  }

  openExternal(uri: string): void {
    this.vscode.postMessage({ type: 'dormouse:openExternal', uri });
  }

  runWorkbenchCommand(command: VSCodeWorkbenchCommand): void {
    this.vscode.postMessage({ type: 'dormouse:runWorkbenchCommand', command });
  }

  readonly browserProviders = BROWSER_PROVIDER_IDS;

  async browser(request: BrowserRequest): Promise<BrowserResult> {
    return await this.requestResponse<BrowserResult>(
      'browser:request', 'browser:result', { request }, (msg) => msg.result, BROWSER_REQUEST_TIMEOUT_MS,
    ) ?? { ok: false, error: 'the browser host timed out' };
  }

  async toolControl(request: ToolHostRequest): Promise<ToolControlResult> {
    // The extension host owns the filesystem (vscode-ext/src/tool-host.ts). A
    // timeout reports an error rather than hanging `dor tool`, which blocks on it.
    const result = await this.requestResponse<ToolControlResult>(
      'tool:control', 'tool:result', { request },
      (msg) => msg.result,
      5000,
    );
    return result ?? { status: 'error', message: 'tool request timed out' };
  }

  async agentSkills(request: AgentSkillsRequest): Promise<AgentSkillStatus[]> {
    // The extension host reads and writes (lib/src/host/agent-skills.ts).
    const reply = await this.requestResponse<{ result?: AgentSkillStatus[]; error?: string }>(
      'skills:request', 'skills:result', { request }, (msg) => msg, 5000,
    );
    if (!reply?.result) throw new Error(reply?.error ?? 'agent skills request timed out');
    return reply.result;
  }

  async mintToolLaunch(id: string, command: string): Promise<MintedLaunch | null> {
    const request = { op: 'launch', id, command } satisfies ToolLaunchRequest;
    return launchOf(await this.requestResponse('tool:control', 'tool:result', { request }, (msg) => msg.result, 5000));
  }

  async saveTool(request: ToolSaveRequest): Promise<ToolSaveResult> {
    return await this.requestResponse<ToolSaveResult>(
      'tool:save', 'tool:saved', { request }, (msg) => msg.result, TOOL_SAVE_BRIDGE_TIMEOUT_MS,
    ) ?? TOOL_SAVE_UNANSWERED;
  }

  async createIframeProxyUrl(url: string, lease?: string): Promise<IframeProxyResult> {
    // The extension host stands up the loopback proxy and serves the bytes (see
    // iframe-proxy-host.ts). On timeout, report unreachable so the panel shows a
    // hint rather than hanging on a never-loading frame.
    const result = await this.requestResponse<IframeProxyResult>(
      // The webview's ancestor chain is only knowable here: it decides who may
      // frame the proxy (`lib/src/lib/embedder-origins.ts`).
      'iframe:createProxyUrl', 'iframe:proxyUrl', {
        url, embedderOrigins: embedderOrigins(), ...(lease ? { lease } : {}),
      },
      (msg) => msg.result,
      5000,
    );
    return result ?? { ok: false, reason: 'unreachable', detail: 'iframe proxy request timed out' };
  }

  releaseIframeProxy(lease: string): void {
    this.vscode.postMessage({ type: 'iframe:releaseProxy', lease });
  }

  onPtyData(handler: PtyDataHandler): void {
    this.ptyData.add(handler);
  }

  offPtyData(handler: PtyDataHandler): void {
    this.ptyData.delete(handler);
  }

  acknowledgePtyData(id: string, chars: number): void {
    this.vscode.postMessage({ type: 'pty:ack', id, chars });
  }

  onPtyExit(handler: (detail: { id: string; exitCode: number }) => void): void {
    this.exitHandlers.add(handler);
  }

  offPtyExit(handler: (detail: { id: string; exitCode: number }) => void): void {
    this.exitHandlers.delete(handler);
  }

  requestInit(): void {
    this.vscode.postMessage({ type: 'dormouse:init' });
    this.pushThemeColors();
  }

  /** Send the resolved terminal theme colors to the extension host so its
   *  parser can answer OSC 10/11/12 color queries (it has no DOM of its own). */
  private pushThemeColors(): void {
    const theme = getTerminalTheme();
    this.vscode.postMessage({
      type: 'dormouse:themeColors',
      foreground: theme.foreground,
      background: theme.background,
      cursor: theme.cursor,
    });
  }

  onPtyList(handler: (detail: { ptys: PtyInfo[] }) => void): void {
    this.listHandlers.add(handler);
  }

  offPtyList(handler: (detail: { ptys: PtyInfo[] }) => void): void {
    this.listHandlers.delete(handler);
  }

  onPtyReplay(handler: (detail: { id: string; data: string }) => void): void {
    this.replayHandlers.add(handler);
  }

  offPtyReplay(handler: (detail: { id: string; data: string }) => void): void {
    this.replayHandlers.delete(handler);
  }

  onRequestSessionFlush(handler: (detail: { requestId: string }) => void): void {
    this.flushRequestHandlers.add(handler);
  }

  offRequestSessionFlush(handler: (detail: { requestId: string }) => void): void {
    this.flushRequestHandlers.delete(handler);
  }

  notifySessionFlushComplete(requestId: string): void {
    this.vscode.postMessage({ type: 'dormouse:flushSessionSaveDone', requestId });
  }

  // --- State persistence ---

  saveState(state: unknown): void {
    this.hostState = state;
    this.vscode.setState(state);
    this.vscode.postMessage({ type: 'dormouse:saveState', state });
  }

  getState(): unknown {
    // vscode.getState() is VSCode's own per-webview storage and persists
    // across re-mount (e.g. panel collapsed then re-expanded). Prefer it
    // so splits made after initial resolve aren't lost — the injected
    // hostState only reflects what the extension put in the HTML at the
    // first resolveWebviewView call. Fall back to hostState on the very
    // first load, before any setState has run.
    return this.vscode.getState() ?? this.hostState;
  }

  /**
   * The recovery commands the extension host captured at its last teardown, from
   * the boot payload. Host-owned and single-use: this is a separate global rather
   * than a field on the persisted session precisely so the webview cannot write it
   * back — a `getState`/`saveState` cycle has nothing to carry forward, so no
   * later restore can replay a stale invocation
   * (docs/compatible-agents.md -> "Cold restore").
   */
  getRecoveryCommands(): Record<string, string> {
    return readInjectedRecoveryCommands();
  }
}
