import type { PtyInputEvent } from '../../../../dor/src/input-events';
import type { TerminalContextRequest, TerminalContextInfo } from '../terminal-context-types';
import type { OpenPort, PaneWebviewHost, PlatformAdapter, PtyDataHandler, PtyInfo, BurrowLink, SpawnPtyOptions, UpdatesPort, WritePtyOptions } from './types';
import type { ManagedVoicePort } from './managed-voice-types';
import type { IframeProxyResult } from './iframe-proxy-types';
import type { ToolControlResult, ToolHostRequest, MintedLaunch, ToolSaveRequest, ToolSaveResult } from './tool-types';
import type { AlertManager } from '../alert-manager';
import { createAlertHost, type AlertHost, type AlertRealm } from '../../host/alert-host';
import { createAlertClient, type AlertClientMethods } from '../../host/alert-client';
import { backspace } from 'dor/commands/picker-core';
import { normalizeExternalUri } from '../external-links';
import { cwdPathsEqual } from '../terminal-state';
import { createOwnerPtyStream, type OwnerPtyStream } from '../../host/owner-pty';
import { createToolMessageSplitter, type SplitPart } from '../tool-message-splitter';
import { applyTerminalSemanticEvents } from '../terminal-state-store';
import { themeColorProvider } from '../terminal-theme';
import { applyLiveToolEvents } from '../tool-events';
import { offerProgramCopy } from '../mouse-selection';
import { PtyDataDispatch } from '../pty-flow';

/** This renderer is its host's one realm. */
const LOCAL_VIEWER = 'local';

export interface FakeScenario {
  name: string;
  chunks: { delay: number; data: string }[];
  exitCode?: number;
  /** Set to true when the final chunk leaves the pty at a shell prompt.
   * The playground shell registry consults this to avoid printing a
   * duplicate prompt on first user input. */
  endsWithPrompt?: boolean;
}

/** `aux` marks an aux terminal's spawn, which runs the fake aux terminal shell. */
export interface PtySpawnDetail { id: string; aux: boolean }

export interface FakePtySize {
  cols: number;
  rows: number;
}

export interface FakePtyResizeDetail extends FakePtySize {
  id: string;
}

const DEFAULT_PTY_SIZE: FakePtySize = { cols: 80, rows: 30 };

/** The `alert*` platform methods, taken from the shared client in the constructor. */
export interface FakePtyAdapter extends AlertClientMethods {}

export class FakePtyAdapter implements PlatformAdapter {
  private readonly ptyData = new PtyDataDispatch((id, chars) => this.acknowledgePtyData(id, chars));
  private exitHandlers = new Set<(detail: { id: string; exitCode: number }) => void>();
  private resizeHandlers = new Set<(detail: FakePtyResizeDetail) => void>();
  private spawnHandlers = new Set<(detail: PtySpawnDetail) => void>();
  /** Each live PTY's shell, as spawned. */
  private terminals = new Map<string, string | undefined>();
  /** The deterministic demo shell behind each aux terminal (docs/specs/terminal-context.md). */
  private auxTerminals = new Map<string, { cwd: string; busy: boolean }>();
  private processCwds = new Map<string, string>();
  /** Placement stories release each aux terminal after fitting its mounted terminal. */
  deferAuxStartup = false;
  private pendingAuxPrompts = new Map<string, () => void>();
  private terminalSizes = new Map<string, FakePtySize>();
  private activeTimers = new Map<string, ReturnType<typeof setTimeout>[]>();
  private defaultScenario: FakeScenario | null = null;
  private scenarioMap = new Map<string, FakeScenario>();
  private inputHandlers = new Map<string, (data: string) => void>();
  /** Each PTY generation's parse site, the one every host's owner runs, with
   *  the OSC 367 splitter a host's PTY manager runs ahead of it. */
  private ownerStreams = new Map<string, OwnerPtyStream & { split(raw: string): SplitPart[] }>();
  private openPortsMap = new Map<string, OpenPort[]>();
  /**
   * The alerts' host role, in process: the renderer's verbs reach it through
   * the client every host shares, and its events come straight back, as they
   * would over a real host's transport (`lib/src/host/alert-host.ts`).
   */
  private alertHost!: AlertHost;
  private stopAlertHost: () => void = () => {};
  private readonly alerts = createAlertClient((command) => this.alertHost.handle(LOCAL_VIEWER, command, this.alertRealm));
  private readonly alertRealm: AlertRealm = {
    answer: (result) => void this.alerts.onEvent('alert:awaitResult', result),
    resendStates: (ids) => {
      for (const id of ids) {
        if (this.alertManager.has(id)) this.alerts.onEvent('alert:state', { id, ...this.alertManager.getState(id) });
      }
    },
    resendSettings: (settings) => void this.alerts.onEvent('alert:settings', { settings }),
  };

  /** The PTY side feeds the manager directly, as a host's own PTYs do. */
  private get alertManager(): AlertManager {
    return this.alertHost.manager;
  }

  // Host-capability flags: mutable and public because the Storybook preview
  // decorator toggles them per story to simulate a host (VS Code) that owns the
  // theme or shell selection, which is what hides the Settings dialog's rows.
  hostOwnsTheme?: boolean;
  hostOwnsShells?: boolean;
  hostOwnsUpdates?: boolean;
  /** The website, which runs on this adapter, may reach open-vsx.org. */
  offersThemeStore?: boolean = true;
  /** The desktop playground turns Labs on; Pocket and Storybook leave it off. */
  offersLabs?: boolean;

  // Same reason, one layer up: a fake platform has no Burrow service behind it, so
  // this stays undefined and the Settings dialog's Network topic renders
  // nothing (`docs/specs/remote-network.md`). The preview decorator installs a
  // stub link for the stories that are *about* that topic.
  burrow?: BurrowLink;

  // The updater's, managed voice's, and agent skills' ports, likewise absent
  // unless a story about one installs it.
  updates?: UpdatesPort;
  managedVoice?: ManagedVoicePort;
  agentSkills?: PlatformAdapter['agentSkills'];

  // Absent unless a page installs them: the website playground answers them
  // from its in-memory filesystem (docs/specs/tutorial.md -> Playground filesystem).
  toolControl?: (request: ToolHostRequest) => Promise<ToolControlResult>;
  createIframeProxyUrl?: (targetUrl: string, lease?: string) => Promise<IframeProxyResult>;
  saveTool?: (request: ToolSaveRequest) => Promise<ToolSaveResult>;
  paneWebview?: PaneWebviewHost;

  /** Where a due push goes. There is no Burrow here, so by default it reaches
   *  no phone; a test sets this to see what would have been sent. */
  onAlertPush?: (sessionId: string, title: string) => void;

  constructor() {
    Object.assign(this, this.alerts.methods);
    this.startAlertHost();
  }

  private startAlertHost(): void {
    const host = createAlertHost({ push: (sessionId, title) => this.onAlertPush?.(sessionId, title) });
    const stops = [
      host.onSpeak((speak) => void this.alerts.onEvent('alert:speak', speak)),
      host.manager.onStateChange((id, state) => void this.alerts.onEvent('alert:state', { id, ...state })),
      host.settings.subscribe((settings) => void this.alerts.onEvent('alert:settings', { settings })),
    ];
    this.alertHost = host;
    this.stopAlertHost = () => {
      for (const stop of stops) stop();
      host.dispose();
    };
  }

  async init(): Promise<void> {}

  setDefaultScenario(scenario: FakeScenario): void {
    this.defaultScenario = scenario;
  }

  clearDefaultScenario(): void {
    this.defaultScenario = null;
  }

  setScenario(id: string, scenario: FakeScenario): void {
    this.scenarioMap.set(id, scenario);
  }

  clearScenario(id: string): void {
    this.scenarioMap.delete(id);
  }

  reset(): void {
    for (const timers of this.activeTimers.values()) {
      timers.forEach(clearTimeout);
    }
    this.activeTimers.clear();
    this.terminals.clear();
    this.auxTerminals.clear();
    this.pendingAuxPrompts.clear();
    this.deferAuxStartup = false;
    this.terminalSizes.clear();
    this.defaultScenario = null;
    this.scenarioMap.clear();
    this.ptyData.clear();
    this.exitHandlers.clear();
    this.resizeHandlers.clear();
    this.spawnHandlers.clear();
    this.inputHandlers.clear();
    this.ownerStreams.clear();
    this.openPortsMap.clear();
    // What this realm parked settles `cancelled`, as a disposing adapter's does.
    this.alerts.dispose();
    this.stopAlertHost();
    this.startAlertHost();
  }

  async getAvailableShells(): Promise<{ name: string; path: string; args?: string[] }[]> {
    return [{ name: 'fake-shell', path: '/bin/fake', args: [] }];
  }

  spawnPty(id: string, options?: SpawnPtyOptions): void {
    // A spawn over a live id stops the displaced generation: only the current
    // one speaks for the id, so its pending output and exit never arrive.
    this.activeTimers.get(id)?.forEach(clearTimeout);
    this.activeTimers.delete(id);
    // A new generation starts its alert state over, from what a cold restore
    // persisted, as every host's spawn does.
    this.alertHost.respawn(id, options?.alert);
    if (options?.aux) {
      this.auxTerminals.set(id, { cwd: options.cwd ?? '/home/demo/projects/dormouse', busy: false });
      this.alertManager.setAux(id, true);
    }
    this.terminals.set(id, options?.shell);
    this.ownerStreams.set(id, this.createOwnerStream(id));
    this.terminalSizes.set(id, {
      cols: options?.cols ?? DEFAULT_PTY_SIZE.cols,
      rows: options?.rows ?? DEFAULT_PTY_SIZE.rows,
    });
    for (const handler of this.spawnHandlers) {
      handler({ id, aux: !!options?.aux });
    }
    if (options?.aux) { this.startAuxShell(id); return; }
    const scenario = this.resolveScenario(id);
    if (scenario) {
      this.playScenario(id, scenario);
    }
  }

  async terminalContext(request: TerminalContextRequest): Promise<TerminalContextInfo> {
    switch (request.op) {
      case 'home':
        return { home: '/home/demo' };
      case 'info':
        return { busy: this.auxTerminals.get(request.id)?.busy ?? false };
      case 'promote':
        if (!request.restore) this.auxTerminals.delete(request.id);
        this.alertManager.setAux(request.id, !!request.restore);
        return {};
      case 'runsIn': {
        const actual = await this.getCwd(request.id);
        return { runsIn: actual === null ? null : cwdPathsEqual(actual, request.path) };
      }
      case 'agent':
        // Playground commands are scripted, never a real agent process.
        return { agent: null };
      case 'openDirectory':
      case 'revealFile':
        // Refused, so the context shows why its button did nothing.
        throw new Error('The playground has no file manager.');
    }
  }

  private startAuxShell(id: string): void {
    const aux = this.auxTerminals.get(id)!;
    let input = '';
    const prompt = () => `\x1b]633;A\x07${aux.cwd} ❯ \x1b]633;B\x07`;
    this.inputHandlers.set(id, data => {
      if (data === '\x03') { aux.busy = false; input = ''; this.sendOutput(id, '^C\r\n\x1b]633;D;130\x07' + prompt()); return; }
      if (aux.busy) return;
      let output = '';
      for (const char of data) {
        if (char === '\r' || char === '\n') {
          const command = input; input = '';
          output += `\r\n\x1b]633;E;${command}\x07\x1b]633;C\x07`;
          if (/^(sleep|nano|vim)\b/.test(command)) { aux.busy = true; output += 'Demo process running. Ctrl+C stops it.\r\n'; continue; }
          const result = command === 'git status' ? 'On branch main\r\nnothing to commit, working tree clean' : command.startsWith('echo ') ? command.slice(5) : command === 'pwd' ? aux.cwd : command ? `Demo shell: ${command}` : '';
          if (result) output += result + '\r\n';
          output += '\x1b]633;D;0\x07' + prompt();
        } else if (char === '\x7f') {
          const erased = backspace(input);
          if (erased) { input = erased.line; output += erased.echo; }
        }
        else { input += char; output += char; }
      }
      if (output) this.sendOutput(id, output);
    });
    const start = () => this.sendOutput(id, prompt());
    this.pendingAuxPrompts.set(id, start);
    if (!this.deferAuxStartup) queueMicrotask(() => {
      // A killed or replaced shell cannot start a newer generation's prompt.
      if (this.pendingAuxPrompts.get(id) === start) this.resumeAuxStartup(id);
    });
  }

  /** Release a deferred first prompt once; retained aux terminals already have one. */
  resumeAuxStartup(id: string): void {
    const start = this.pendingAuxPrompts.get(id);
    this.pendingAuxPrompts.delete(id);
    start?.();
  }

  private resolveScenario(id: string): FakeScenario | null {
    return this.scenarioMap.get(id) ?? this.defaultScenario;
  }

  writePty(id: string, data: string, options?: WritePtyOptions): void {
    this.alertManager.onWrite(id, options);
    if (!this.terminals.has(id)) return;
    // Only echo if no scenario is actively playing
    if (this.activeTimers.has(id)) return;
    // Route to custom input handler if set
    const inputHandler = this.inputHandlers.get(id);
    if (inputHandler) {
      inputHandler(data);
      return;
    }
    this.emitPtyData(id, data);
  }

  async sendPtyInput(id: string, events: readonly PtyInputEvent[], signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new Error('PTY input cancelled');
    if (!this.terminals.has(id)) throw new Error('PTY is not running');
    for (const event of events) this.writePty(id, event.data);
  }

  resizePty(id: string, cols: number, rows: number): void {
    if (!this.terminals.has(id)) return;
    const next = { cols, rows };
    const prev = this.terminalSizes.get(id);
    if (prev?.cols === cols && prev.rows === rows) return;
    this.terminalSizes.set(id, next);
    for (const handler of this.resizeHandlers) {
      handler({ id, ...next });
    }
  }

  killPty(id: string): void {
    // Only a PTY that is running reports the exit its kill causes; an id with
    // none stops nothing, and a host reports nothing for it.
    const running = this.terminals.has(id);
    this.activeTimers.get(id)?.forEach(clearTimeout);
    this.activeTimers.delete(id);
    this.terminals.delete(id);
    this.pendingAuxPrompts.delete(id);
    this.terminalSizes.delete(id);
    this.inputHandlers.delete(id);
    this.ownerStreams.delete(id);
    this.openPortsMap.delete(id);
    // The Session is over, so its alert state goes with it.
    this.alertManager.remove(id);
    this.auxTerminals.delete(id);
    if (!running) return;
    for (const handler of this.exitHandlers) {
      handler({ id, exitCode: 0 });
    }
  }

  onPtyData(handler: PtyDataHandler): void {
    this.ptyData.add(handler);
  }

  offPtyData(handler: PtyDataHandler): void {
    this.ptyData.delete(handler);
  }

  /** In process, nothing to pause: the fake's scenarios are finite. */
  acknowledgePtyData(_id: string, _chars: number): void {}

  onPtyExit(handler: (detail: { id: string; exitCode: number }) => void): void {
    this.exitHandlers.add(handler);
  }

  offPtyExit(handler: (detail: { id: string; exitCode: number }) => void): void {
    this.exitHandlers.delete(handler);
  }

  async getCwd(id: string): Promise<string | null> { return this.auxTerminals.get(id)?.cwd ?? this.processCwds.get(id) ?? null; }

  /** The process directory a test wants a host read of `id` to answer. */
  setProcessCwd(id: string, cwd: string): void {
    this.processCwds.set(id, cwd);
  }

  /** Ports the playground/tests want a given terminal to report. */
  setOpenPorts(id: string, ports: OpenPort[]): void {
    this.openPortsMap.set(id, ports);
  }

  async getOpenPorts(id: string): Promise<OpenPort[]> {
    if (!this.terminals.has(id)) return [];
    return this.openPortsMap.get(id) ?? [];
  }

  /** Per id through `getOpenPorts`, so a test overriding it covers both;
   *  an id whose lookup throws is left out, as a failed host scan is. */
  async getOpenPortsMany(ids: string[]): Promise<Record<string, OpenPort[]>> {
    const entries = await Promise.all(ids.map(async (id) => {
      try {
        return [[id, await this.getOpenPorts(id)] as const];
      } catch {
        return [];
      }
    }));
    return Object.fromEntries(entries.flat());
  }

  getPtySize(id: string): FakePtySize {
    return this.terminalSizes.get(id) ?? DEFAULT_PTY_SIZE;
  }

  hasPty(id: string): boolean {
    return this.terminals.has(id);
  }

  /** True when the scenario assigned to `id` (or the default scenario, if
   *  no per-id scenario is set) leaves the pty at a shell prompt. */
  scenarioEndsWithPrompt(id: string): boolean {
    return this.resolveScenario(id)?.endsWithPrompt === true;
  }

  async readClipboardFilePaths(): Promise<string[] | null> { return null; }
  async readClipboardImageAsFilePath(): Promise<string | null> { return null; }
  openExternal(uri: string): void {
    const normalized = normalizeExternalUri(uri);
    if (!normalized || typeof window === 'undefined') return;
    window.open(normalized, '_blank', 'noopener,noreferrer');
  }

  requestInit(): void {}
  onPtyList(_handler: (detail: { ptys: PtyInfo[] }) => void): void {}
  offPtyList(_handler: (detail: { ptys: PtyInfo[] }) => void): void {}
  onPtyReplay(_handler: (detail: { id: string; data: string }) => void): void {}
  offPtyReplay(_handler: (detail: { id: string; data: string }) => void): void {}
  onPtyResize(handler: (detail: FakePtyResizeDetail) => void): () => void {
    this.resizeHandlers.add(handler);
    return () => {
      this.resizeHandlers.delete(handler);
    };
  }
  /** Fires synchronously inside `spawnPty(id)` after the pty is registered
   *  but before its scenario starts playing. Returns an unsubscribe fn. */
  onPtySpawn(handler: (detail: PtySpawnDetail) => void): () => void {
    this.spawnHandlers.add(handler);
    return () => {
      this.spawnHandlers.delete(handler);
    };
  }
  onRequestSessionFlush(_handler: (detail: { requestId: string }) => void): void {}
  offRequestSessionFlush(_handler: (detail: { requestId: string }) => void): void {}
  notifySessionFlushComplete(_requestId: string): void {}

  private savedState: unknown = null;
  saveState(state: unknown): void { this.savedState = state; }
  getState(): unknown { return this.savedState; }

  /** Register a custom input handler for a terminal. When set, `writePty` routes
   *  keystrokes to this handler instead of the default echo behavior. */
  setInputHandler(id: string, handler: (data: string) => void): void {
    this.inputHandlers.set(id, handler);
  }

  clearInputHandler(id: string): void {
    this.inputHandlers.delete(id);
  }

  /**
   * Send data to a terminal's output (as if the PTY produced it). Drives
   * the alert-manager's activity feed the same way real PTY data does in
   * the Tauri/VSCode adapters — without this, browser-side echo (e.g.
   * TutorialShell's per-character echo, AsciiSplashRunner frames) never
   * reaches the activity monitor and a pane can never ring.
   *
   * Pass `{ skipActivity: true }` for writes that are pure UI chrome and
   * shouldn't count as a "task is active" signal — e.g. a tutorial TUI
   * re-rendering its menu on state change. Without the opt-out, every
   * runner frame would look like work on whichever pane hosts the runner.
   */
  sendOutput(id: string, data: string, options: { skipActivity?: boolean } = {}): void {
    if (!this.terminals.has(id)) return;
    this.emitPtyData(id, data, options);
  }

  private playScenario(id: string, scenario: FakeScenario): void {
    const timers: ReturnType<typeof setTimeout>[] = [];
    this.activeTimers.set(id, timers);

    let cumulativeDelay = 0;
    for (const chunk of scenario.chunks) {
      cumulativeDelay += chunk.delay;
      const timer = setTimeout(() => {
        if (!this.terminals.has(id)) return;
        this.emitPtyData(id, chunk.data);
      }, cumulativeDelay);
      timers.push(timer);
    }

    const { exitCode } = scenario;
    if (exitCode !== undefined) {
      const exitTimer = setTimeout(() => {
        if (!this.terminals.has(id)) return;
        // The process is gone: a later kill of the id stops nothing and reports
        // nothing, as a host that forgot the PTY on its exit does.
        this.terminals.delete(id);
        this.activeTimers.delete(id);
        this.alertManager.onExit(id, exitCode);
        for (const handler of this.exitHandlers) {
          handler({ id, exitCode });
        }
      }, cumulativeDelay + 100);
      timers.push(exitTimer);
    } else {
      // Clean up timer tracking after last chunk fires (terminal stays alive)
      const cleanupTimer = setTimeout(() => {
        this.activeTimers.delete(id);
      }, cumulativeDelay + 1);
      timers.push(cleanupTimer);
    }
  }

  async mintToolLaunch(id: string, command: string): Promise<MintedLaunch | null> {
    return this.terminals.has(id) ? { launch: this.ownerStream(id).toolKeys.mint(command), shell: this.terminals.get(id) } : null;
  }

  /** `dor __tool-key` from Session `id`: the run's key, once. */
  redeemToolLaunch(id: string, launch: string): string | null {
    return this.ownerStreams.get(id)?.toolKeys.redeem(launch) ?? null;
  }

  private ownerStream(id: string) {
    let stream = this.ownerStreams.get(id);
    if (!stream) {
      stream = this.createOwnerStream(id);
      this.ownerStreams.set(id, stream);
    }
    return stream;
  }

  private createOwnerStream(id: string) {
    return Object.assign(createOwnerPtyStream(id, {
      alerts: this.alertManager,
      colorProvider: themeColorProvider,
      // The Tool and terminal-state stores are this renderer's own.
      onToolEvents: events => applyLiveToolEvents(id, events),
      onSemanticEvents: events => applyTerminalSemanticEvents(id, events),
      writeResponse: data => this.inputHandlers.get(id)?.(data),
      onClipboardOffer: text => offerProgramCopy(id, text),
      onChunk: chunk => this.ptyData.deliver({ id, ...chunk }),
    }), { split: createToolMessageSplitter() });
  }

  private emitPtyData(id: string, data: string, options: { skipActivity?: boolean } = {}): void {
    const stream = this.ownerStream(id);
    for (const part of stream.split(data)) {
      if (typeof part !== 'string') stream.toolKeys.message(part.tool);
      else if (options.skipActivity) stream.writeChrome(part);
      else stream.write(part);
    }
  }
}
