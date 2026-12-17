import { hostname } from 'node:os';
import * as vscode from 'vscode';
import * as ptyManager from './pty-manager';
import { createAlertHost, type AlertRealm } from '../../lib/src/host/alert-host';
import { alertedPty, createOwnerPtyStream, replayExtras, toolKeyResult, type OwnerPtyStream } from '../../lib/src/host/owner-pty';
import {
  parseTerminalColors,
  type TerminalColorProvider,
  type TerminalColors,
} from '../../lib/src/lib/terminal-protocol';
import type { ToolEvent } from '../../lib/src/lib/tool-events';
import type { ProcessedPtyChunk } from '../../lib/src/lib/processed-pty-stream';
import { normalizeExternalUri } from '../../lib/src/lib/external-links';
import { VSCODE_WORKBENCH_COMMANDS } from '../../lib/src/lib/vscode-keybindings';
import { computeWorkspaceUnion, type WorkspaceUnion } from '../../lib/src/lib/workspace-union';
import type { ActivityState } from '../../lib/src/lib/session-activity-store';
import type { TerminalSemanticEvent } from '../../lib/src/lib/terminal-state';
import type { WebviewMessage, ExtensionMessage } from './message-types';
import type { DorControlRequest } from './pty-manager';
import { dorWorkspaceRefusal } from './dor-workspace-guard';
import { runBrowserRequest } from './agent-browser-host';
import { createIframeProxyUrl, releaseIframeProxyLease } from './iframe-proxy-host';
import { toolControl } from './tool-host';
import { agentSkills } from '../../lib/src/host/agent-skills';
import { requestToolSave } from '../../lib/src/host/tool-save';
import { issueHostToken } from '../../lib/src/host/program-resume';
import { reserveSurfaceIds } from './surface-ids';
import { maxSurfaceIdNumber, TOOL_REDEEM_METHOD } from 'dor/protocol';
import type { ToolHostRequest } from '../../lib/src/lib/platform/types';
import type { ToolLaunchResult } from '../../lib/src/lib/platform/tool-types';
import { askBudgetMs, silentAnswers, type AskAnswers } from '../../lib/src/host/remote/service-protocol';
import { configurePeerLink, remoteNotifyPeerChange } from './peer-link';
import { createProcessedPtyStreams } from './processed-pty-streams';
import { programResume } from './session-state';
import {
  burrowAllowedNetworks,
  burrowNetworkAllowed,
  configureBurrow,
  deliverCommandResult,
  deliverUiEvent,
  dropForwardedCommands,
  greetPeerWindow,
  handleForwardedCommand,
  handleForwardedPush,
  handleBurrowCommand,
  notifyDirectoryChanged,
  pushAlert,
} from './burrow';
import { log } from './log';
import { configureManagedVoice, handleVoiceCommand } from './managed-voice';
import type { WebviewChannel } from './webview-messaging';

const clipboardOps = require('../../standalone/sidecar/clipboard-ops.js') as {
  readClipboardFilePaths(): Promise<string[]>;
  readClipboardImageAsFilePath(): Promise<string | null>;
};

// Global set of PTY IDs claimed by any router instance.
// Prevents reconnecting routers from stealing PTYs owned by other webviews.
const globalOwnedPtyIds = new Set<string>();

interface ActiveRouter {
  flushSessionSave(timeoutMs?: number): Promise<void>;
  ownsPty(id: string): boolean;
  forwardDorControlRequest(request: DorControlRequest): void;
  send(message: ExtensionMessage): void;
  ask(requestId: string, op: string, params: unknown): void;
}

let nextBrokerRequestId = 0;

interface PendingRequest {
  /** Answers still outstanding, so a miss settles as fast as a hit. */
  pending: Set<ActiveRouter>;
  results: unknown[];
  settle: () => void;
  timer: ReturnType<typeof setTimeout>;
}
const peerRequests = new Map<string, PendingRequest>();
const processedPtyStreams = createProcessedPtyStreams(
  subscribeProcessedPty,
  onProcessedPtyExit,
  ptyManager.getPtyStatus,
);

// The link reaches other windows; it must never call back into a fan-out that
// would reach them again, so it only ever gets the in-window broker.
configurePeerLink({
  brokerRequest,
  invalidateDirectory: notifyDirectoryChanged,
  streamPty: processedPtyStreams.streamPty,
  writePty: writeClientInput,
  resizePty: ptyManager.resize,
  // Peer PTYs use generated provider-local route handles. Keep those handles
  // outside this window's real PTY namespace so local ids always fall through
  // to the manager that owns them.
  ownsPty: (ptyId) => ptyManager.hasPty(ptyId) || globalOwnedPtyIds.has(ptyId),
  // The Burrow half: which of these fire depends on which side of the bind this
  // window landed on, and the link is what knows that.
  handleForwardedCommand,
  dropForwardedCommands,
  handleForwardedPush,
  deliverCommandResult,
  deliverUiEvent,
  onClientAuthenticated: greetPeerWindow,
});

configureManagedVoice({
  broadcastStatus: (status) => broadcastToWebviews({ type: 'voice:status', status }),
  networkAllowed: burrowNetworkAllowed,
});

configureBurrow({
  brokerRequest,
  broadcastToWebviews,
  streamPty: processedPtyStreams.streamPty,
  writePty: writeClientInput,
  resizePty: ptyManager.resize,
});

/**
 * A remote Client's input, reaching this window's PTY from its own Burrow or
 * over the peer link from the broker's.
 */
function writeClientInput(ptyId: string, data: string): void {
  alertedPtys.writeClientInput(ptyId, data);
  for (const listener of clientInputListeners) listener(ptyId);
}

/**
 * Put one question to every webview in this window and settle with everything
 * they answered.
 *
 * The Burrow runs in the extension host, but a window's terminals are
 * spread across its webviews — each has its own xterm registry, so the Burrow can
 * neither list nor attach to a pane without asking. See docs/specs/vscode.md →
 * "Peer surfaces".
 *
 * `op` and `params` are opaque here on purpose: the operation map lives in
 * `lib/src/remote/burrow/peer-surfaces.ts`, and one fan-out rule covers all of
 * it — every webview answers with zero or more results, so a webview that owns
 * nothing settles the request as fast as the one that does. The budget is the
 * backstop for a webview with no live content, which must not hang the phone's
 * picker; it is the *inner* one, deliberately shorter than the broker's
 * cross-window `PEER_REPLY_BUDGET_MS`, which has to contain a whole run of this
 * plus two socket hops. The asker is this window's own Burrow service, or the
 * broker window's over the link, never a webview; that is why it is a plain
 * promise rather than message plumbing.
 */
function brokerRequest(op: string, params: unknown): Promise<AskAnswers> {
  const peers = [...activeRouters];
  if (peers.length === 0) return Promise.resolve([]);

  const requestId = `broker-${++nextBrokerRequestId}`;
  return new Promise((resolve) => {
    const settle = () => {
      const request = peerRequests.get(requestId);
      if (!request) return;
      peerRequests.delete(requestId);
      clearTimeout(request.timer);
      resolve(request.pending.size > 0 ? silentAnswers(request.results) : request.results);
    };
    peerRequests.set(requestId, {
      pending: new Set(peers),
      results: [],
      settle,
      timer: setTimeout(settle, askBudgetMs(op)),
    });
    for (const peer of peers) peer.ask(requestId, op, params);
  });
}

/**
 * Post one message to every live webview in this window.
 *
 * The Burrow's results ride this rather than a reply to one webview: the service
 * answers a `burrowRequestId`, and only the adapter that minted it holds a pending
 * command for it (`lib/src/lib/platform/vscode-adapter.ts`).
 */
function broadcastToWebviews(message: ExtensionMessage): void {
  for (const router of activeRouters) router.send(message);
}

/**
 * Keep every webview's default-shell slot current, the view's and each editor
 * panel's alike: a panel otherwise learns the shell only at its next init.
 */
export function broadcastSelectedShell(selected: { shell?: string; args?: string[] } | null): void {
  broadcastToWebviews({ type: 'dormouse:selectedShell', shell: selected?.shell, args: selected?.args });
}

const activeRouters = new Set<ActiveRouter>();
let nextFlushRequestId = 0;
/** Tags each router's engagement viewer in the shared alert manager. */
let nextRouterId = 0;
const ALLOWED_WORKBENCH_COMMANDS = new Set<string>(VSCODE_WORKBENCH_COMMANDS);

// This window's alerts, in the host role standalone's sidecar runs too
// (`lib/src/host/alert-host.ts`). They survive router disposal, so alert state
// persists across webview collapse/expand cycles; each router is one realm. A
// due push goes from here, whether or not a webview shows its Session.
const alertHost = createAlertHost({ push: pushAlert });
const alertManager = alertHost.manager;

/**
 * This VS Code window's state, as `activate` reports it. Focused and recently
 * active, the window is one more viewer — with no focus, so it engages no
 * Session — which holds back a push: the user may be working outside the
 * Dormouse webview (`docs/specs/alert.md` -> Alarm
 * settings). Focus alone must not count, or a focused window left behind
 * would silence the walked-away channel.
 */
const WINDOW_VIEWER = 'vscode-window';
export function reportWindowPresence(state: vscode.WindowState): void {
  alertManager.setViewer(WINDOW_VIEWER, { present: state.focused && state.active, focusId: null });
}
/** Every PTY write, as the alerts must see it. */
const alertedPtys = alertedPty(alertManager, ptyManager);
/**
 * This window's parse sites: one per PTY generation, created at spawn and fed
 * every chunk from there, so the extension host answers each query once and both
 * projections reach every consumer (`docs/specs/terminal-escapes.md` → "Parsing
 * location").
 */
const ownerPtyStreams = new Map<string, OwnerPtyStream>();
/** Each generation's shell nonce (`TerminalProtocolParser`), issued at its spawn. */
const shellNonces = new Map<string, string>();
/** The nonce of each exited generation whose shell had signed, kept past its
 *  exit: its replay and any post-exit flush still read signed. */
const exitedSignedNonces = new Map<string, string>();

// The extension-host parser has no DOM, so webviews push their resolved terminal
// theme colors (see VSCodeAdapter.pushThemeColors). Cached here and read lazily
// per query so the parser can answer OSC 10/11/12 like the standalone adapter;
// null until the first push, in which case queries fall through to xterm.js.
let latestThemeColors: TerminalColors | null = null;
const themeColorProvider: TerminalColorProvider = (target) => latestThemeColors?.[target] ?? null;

// Subscribers that want each PTY chunk *after* OSC sequences have been parsed
// out (display path). Decoupled from ptyManager.addCallbacks so we only run
// the protocol parser once per chunk regardless of webview count.
type ProcessedDataListener = (id: string, visibleData: string, textData?: string) => void;
const processedDataListeners = new Set<ProcessedDataListener>();
type ProcessedExitListener = (id: string, exitCode: number) => void;
const processedExitListeners = new Set<ProcessedExitListener>();
type SemanticEventsListener = (id: string, events: TerminalSemanticEvent[]) => void;
const semanticEventsListeners = new Set<SemanticEventsListener>();
const toolEventsListeners = new Set<(id: string, events: ToolEvent[]) => void>();
const clipboardOfferListeners = new Set<(id: string, text: string) => void>();
const clientInputListeners = new Set<(id: string) => void>();

function onProcessedPtyData(listener: ProcessedDataListener): () => void {
  processedDataListeners.add(listener);
  return () => { processedDataListeners.delete(listener); };
}

function onProcessedPtyExit(listener: ProcessedExitListener): () => void {
  processedExitListeners.add(listener);
  return () => { processedExitListeners.delete(listener); };
}

function onTerminalSemanticEvents(listener: SemanticEventsListener): () => void {
  semanticEventsListeners.add(listener);
  return () => { semanticEventsListeners.delete(listener); };
}

alertManager.onStateChange((id, state) => {
  log.info(`[alert] ${id}: → ${state.status} (todo=${state.todo})`);
});

// Feed PTY data to the alert manager so it can track activity.
// This is module-level so it runs regardless of webview visibility.
ptyManager.addCallbacks({
  onData(id: string, data: string) {
    getOwnerPtyStream(id).write(data);
  },
  onToolMessage(id: string, body: string) {
    // A message with no stream to act under has no live key.
    ownerPtyStreams.get(id)?.toolKeys.message(body);
  },
  onExit(id: string, exitCode: number) {
    log.info(`[alert-feed] ${id}: PTY exited`);
    alertManager.onExit(id, exitCode);
    programResume.forget(id);
    const signedNonce = ownerPtyStreams.get(id)?.signedNonce;
    if (signedNonce) exitedSignedNonces.set(id, signedNonce);
    ownerPtyStreams.delete(id);
    for (const listener of processedExitListeners) listener(id, exitCode);
  },
});

ptyManager.onDorControlRequest((request) => {
  // `dor __tool-key` is answered here, by the PTY's owner, never a webview
  // (docs/specs/dor-tool.md -> OSC 367).
  if (request.method === TOOL_REDEEM_METHOD) {
    const stream = request.surfaceId === undefined ? undefined : ownerPtyStreams.get(request.surfaceId);
    ptyManager.respondDorControl({ requestId: request.requestId, ...toolKeyResult(stream, request.params) });
    return;
  }
  // Refused here rather than in the webview: only the extension host knows
  // this window holds several Dormouse webviews, each its own Workspace
  // (`dor-workspace-guard.ts`).
  const refusal = dorWorkspaceRefusal(request.method, request.params);
  if (refusal) {
    ptyManager.respondDorControl({ requestId: request.requestId, ok: false, error: refusal });
    return;
  }
  const routers = [...activeRouters];
  const router = request.surfaceId
    ? routers.find((candidate) => candidate.ownsPty(request.surfaceId!))
    : routers[0];

  if (!router) {
    ptyManager.respondDorControl({
      requestId: request.requestId,
      ok: false,
      error: request.surfaceId
        ? `No Dormouse webview owns surface '${request.surfaceId}'`
        : 'No Dormouse webview is available to handle dor',
    });
    return;
  }

  router.forwardDorControlRequest(request);
});

// Broadcast rather than route: only the webview actually holding this requestId
// has anything to abort, and it recognizes its own id. Tracking which router got
// which request would buy nothing a no-op lookup does not already give us.
ptyManager.onDorControlCancel((cancel) => {
  broadcastToWebviews({ type: 'dor:controlCancel', requestId: cancel.requestId });
});

function getOwnerPtyStream(id: string): OwnerPtyStream {
  let stream = ownerPtyStreams.get(id);
  if (!stream) {
    stream = createOwnerPtyStream(id, {
      alerts: alertManager,
      colorProvider: themeColorProvider,
      localHost: hostname(),
      shellNonce: shellNonces.get(id),
      signed: exitedSignedNonces.has(id),
      onToolEvents: (events) => { for (const listener of toolEventsListeners) listener(id, events); },
      onSemanticEvents: (events) => { for (const listener of semanticEventsListeners) listener(id, events); },
      onClipboardOffer: (text) => { for (const listener of clipboardOfferListeners) listener(id, text); },
      onResumeReport: (body) => programResume.report(id, body),
      writeResponse: (response) => ptyManager.write(id, response),
      onChunk: (chunk) => { for (const listener of processedDataListeners) listener(id, chunk.data, chunk.textData); },
    });
    ownerPtyStreams.set(id, stream);
  }
  return stream;
}

/**
 * Attach one remote sink to a PTY's own parse, so it inherits the byte
 * boundaries of everything that came before it — and, when it lands inside a
 * forwarded string control, waits out that payload.
 */
function subscribeProcessedPty(
  ptyId: string,
  onChunk: (chunk: ProcessedPtyChunk) => void,
): () => void {
  const stream = getOwnerPtyStream(ptyId);
  const unsubscribe = stream.subscribe(onChunk);
  return () => {
    unsubscribe();
    // A stream stood up only to serve an attachment to a PTY that is no longer
    // live has nothing left to parse, and the exit that would have retired it
    // has been and gone; without this the window retains one parser per surface
    // id that was ever attached to. Liveness, not `hasPty`, which stays true for
    // a PTY that has already exited.
    if (stream.hasSinks || ptyManager.getPtyStatus(ptyId)?.alive === true) return;
    if (ownerPtyStreams.get(ptyId) === stream) ownerPtyStreams.delete(ptyId);
  };
}

/** The host is about to interrupt this Session's run itself (the shutdown
 *  capture): its end is no news. */
export function silenceAlertRun(id: string): void {
  alertManager.silenceRun(id);
}

export function getAlertStates() {
  return alertManager.getAllStates();
}

export async function flushAllSessions(timeoutMs = 1000): Promise<void> {
  await Promise.all([...activeRouters].map((router) => router.flushSessionSave(timeoutMs)));
}

export function attachRouter(
  channel: WebviewChannel,
  options?: {
    killOnDispose?: boolean;
    onSaveState?: (state: unknown) => void | PromiseLike<void>;
    getSelectedShell?: () => { shell?: string; args?: string[] } | null;
    // Called with this webview's Workspace union status whenever it changes
    // (owned-PTY alert state, or a PTY claimed/released). The host reflects it
    // onto native chrome (tab title / view badge). See docs/specs/vscode.md.
    onUnion?: (union: WorkspaceUnion) => void;
    // Whether VS Code shows this webview. A retained hidden webview is not
    // promised a `hidden` page, so the webview is told, on (re)initializing
    // and on each change (docs/specs/dor-browser.md → "Resource Policy").
    shown?: { current(): boolean; onDidChange: vscode.Event<unknown> };
  },
): vscode.Disposable {
  const killOnDispose = options?.killOnDispose ?? false;
  // Only a router whose PTYs outlive it (the WebviewView's) leaves live PTYs
  // unowned, so only such a router claims them back at `dormouse:init`; a
  // panel kills its own.
  const adoptOrphans = !killOnDispose;
  // Also this webview's realm of the alerts, so one webview's blur never
  // touches another's (docs/specs/alert.md → Engagement).
  const routerId = `router-${++nextRouterId}`;

  // The router's only send path — it stamps this webview's message token, which
  // the webview requires (docs/specs/vscode.md → "Webview message
  // authentication"). A raw `vscode.Webview` never reaches this scope.
  const post = (message: ExtensionMessage): Thenable<boolean> => channel.post(message);
  // `onDidChangeViewState` also fires on focus and column moves: post changes.
  let sentShown: boolean | undefined;
  const postShown = (always = false) => {
    if (!options?.shown) return;
    const shown = options.shown.current();
    if (!always && shown === sentShown) return;
    sentShown = shown;
    void post({ type: 'dormouse:shown', shown } satisfies ExtensionMessage);
  };
  const shownDisposable = options?.shown?.onDidChange(() => postShown());

  // Track which PTY IDs were spawned (or reconnected) through this webview
  const ownedPtyIds = new Set<string>();
  const pendingFlushRequests = new Map<string, { resolve: () => void; timeout: ReturnType<typeof setTimeout> }>();
  let pendingSave = Promise.resolve();
  let disposed = false;

  // Webview-facing subscriptions — only active when the webview has live content.
  // Subscribed on dormouse:init, unsubscribed when webview content is gone.
  let disconnectWebview: (() => void) | null = null;
  const removeAlertSettingsListener = alertHost.settings.subscribe((settings) => {
    void post({ type: 'alert:settings', settings } satisfies ExtensionMessage);
  });
  /** Where the alerts answer this webview. Posted even while it is being
   *  disposed: a realm's end answers what it parked synchronously. */
  const realm: AlertRealm = {
    answer: (result) => void post({ type: 'alert:awaitResult', ...result } satisfies ExtensionMessage),
    resendStates: (ids) => {
      for (const id of ids) {
        if (ownedPtyIds.has(id)) post({ type: 'alert:state', id, ...alertManager.getState(id) } satisfies ExtensionMessage);
      }
    },
    resendSettings: (settings) => void post({ type: 'alert:settings', settings } satisfies ExtensionMessage),
  };

  function claim(id: string): void {
    ownedPtyIds.add(id);
    globalOwnedPtyIds.add(id);
    notifyUnion();
  }

  function release(id: string): void {
    ownedPtyIds.delete(id);
    globalOwnedPtyIds.delete(id);
    notifyUnion();
  }

  // Project this webview's Workspace union over its owned PTYs and hand it to
  // the host so it can update native chrome. Reuses the shared projection so the
  // rule (only terminals ring; any surface may TODO; count owing attention)
  // matches everywhere (docs/specs/alert.md).
  function notifyUnion(): void {
    if (!options?.onUnion) return;
    const states = new Map<string, ActivityState>();
    for (const id of ownedPtyIds) states.set(id, alertManager.getState(id));
    options.onUnion(computeWorkspaceUnion(ownedPtyIds, states));
  }

  function resolveFlushRequest(requestId: string): void {
    const pending = pendingFlushRequests.get(requestId);
    if (!pending) return;
    pendingFlushRequests.delete(requestId);
    clearTimeout(pending.timeout);
    pending.resolve();
  }

  function resolveAllFlushRequests(): void {
    for (const requestId of [...pendingFlushRequests.keys()]) {
      resolveFlushRequest(requestId);
    }
  }

  function flushSessionSave(timeoutMs = 1000): Promise<void> {
    if (disposed || !disconnectWebview) return Promise.resolve();

    const requestId = `flush-${++nextFlushRequestId}`;
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        pendingFlushRequests.delete(requestId);
        resolve();
      }, timeoutMs);

      pendingFlushRequests.set(requestId, {
        resolve,
        timeout,
      });

      void post({ type: 'dormouse:flushSessionSave', requestId } satisfies ExtensionMessage);
    });
  }

  function ownsPty(id: string): boolean {
    return ownedPtyIds.has(id);
  }

  function forwardDorControlRequest(request: DorControlRequest): void {
    void post({
      type: 'dor:controlRequest',
      requestId: request.requestId,
      surfaceId: request.surfaceId,
      auxParentId: request.auxParentId,
      method: request.method,
      params: request.params ?? {},
    } satisfies ExtensionMessage).then(
      (posted) => {
        if (posted) return;
        ptyManager.respondDorControl({
          requestId: request.requestId,
          ok: false,
          error: 'Dormouse webview is not available to handle dor',
        });
      },
      (err) => {
        ptyManager.respondDorControl({
          requestId: request.requestId,
          ok: false,
          error: `Failed to forward dor request: ${err?.message ?? err}`,
        });
      },
    );
  }

  /**
   * Subscribe PTY data and alert state forwarding to the webview.
   * Called when the webview sends dormouse:init (proving it has live content).
   * Returns a cleanup function that unsubscribes everything.
   */
  function connectWebview(): () => void {
    const removeProcessedListener = onProcessedPtyData((id, visibleData, textData) => {
      if (!ownedPtyIds.has(id)) return;
      post({ type: 'pty:data', id, data: visibleData, textData } satisfies ExtensionMessage);
      ptyManager.sentOutput(id, visibleData.length);
    });
    const onToolEvents = (id: string, events: ToolEvent[]) => {
      if (ownedPtyIds.has(id)) post({ type: 'terminal:toolEvents', id, events } satisfies ExtensionMessage);
    };
    toolEventsListeners.add(onToolEvents);
    const onClipboardOffer = (id: string, text: string) => {
      if (ownedPtyIds.has(id)) post({ type: 'terminal:clipboardOffer', id, text } satisfies ExtensionMessage);
    };
    clipboardOfferListeners.add(onClipboardOffer);
    const onClientInput = (id: string) => {
      if (ownedPtyIds.has(id)) post({ type: 'terminal:clientInput', id } satisfies ExtensionMessage);
    };
    clientInputListeners.add(onClientInput);
    const removeSemanticListener = onTerminalSemanticEvents((id, events) => {
      if (!ownedPtyIds.has(id)) return;
      post({ type: 'terminal:semanticEvents', id, events } satisfies ExtensionMessage);
    });
    const removeExitListener = onProcessedPtyExit((id, exitCode) => {
      if (!ownedPtyIds.has(id)) return;
      post({ type: 'pty:exit', id, exitCode } satisfies ExtensionMessage);
    });

    const removeAlertListener = alertManager.onStateChange((id, state) => {
      if (!ownedPtyIds.has(id)) return;
      post({ type: 'alert:state', id, ...state } satisfies ExtensionMessage);
      notifyUnion();
    });
    // Speech needs a renderer, so a Session no connected webview shows is not
    // spoken (`docs/specs/alert.md` -> Alarm settings).
    const removeSpeakListener = alertHost.onSpeak((speak) => {
      if (ownedPtyIds.has(speak.id)) post({ type: 'alert:speak', ...speak } satisfies ExtensionMessage);
    });

    return () => {
      removeProcessedListener();
      removeSemanticListener();
      toolEventsListeners.delete(onToolEvents);
      clipboardOfferListeners.delete(onClipboardOffer);
      clientInputListeners.delete(onClientInput);
      removeExitListener();
      removeAlertListener();
      removeSpeakListener();
    };
  }

  const messageDisposable = channel.onDidReceiveMessage((msg: WebviewMessage) => {
    switch (msg.type) {
      case 'pty:context': {
        const request = msg.request;
        if ((request.op !== 'home' && !ownedPtyIds.has(request.id)) || (request.op === 'promote' && request.restore && !ownedPtyIds.has(request.restore.parentId))) {
          post({ type: 'pty:contextResult', requestId: msg.requestId, result: { error: 'Terminal is not owned by this workspace' } });
          break;
        }
        ptyManager.terminalContext(request).then(result => {
          if (!result.error && request.op === 'promote') alertManager.setAux(request.id, !!request.restore);
          post({ type: 'pty:contextResult', requestId: msg.requestId, result });
        }, error => post({ type: 'pty:contextResult', requestId: msg.requestId, result: { error: String(error) } }));
        break;
      }
      case 'pty:spawn': {
        if (msg.options?.aux && (!ownedPtyIds.has(msg.options.aux.parentId) || ptyManager.auxPtys.has(msg.options.aux.parentId))) {
          post({ type: 'pty:exit', id: msg.id, exitCode: 1 });
          break;
        }
        const { alert, ...spawnOptions } = msg.options ?? {};
        // Claimed first, so the state a cold restore's persisted TODO seeds
        // reaches this webview.
        claim(msg.id);
        // A fresh generation under this id: its alert state starts over, and
        // the parser is retired rather than let its half-read sequence splice
        // onto the new PTY's first bytes.
        alertHost.respawn(msg.id, alert);
        if (msg.options?.aux) alertManager.setAux(msg.id, true);
        processedPtyStreams.endGeneration(msg.id);
        ownerPtyStreams.delete(msg.id);
        if (!spawnOptions.cwd) {
          spawnOptions.cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        }
        // The host's tokens, set last so no webview option can name one: the
        // resume token, and the nonce its integrated shell signs boundaries
        // with (docs/specs/terminal-state.md -> "Shell-integration injection").
        const shellNonce = issueHostToken();
        shellNonces.set(msg.id, shellNonce);
        exitedSignedNonces.delete(msg.id);
        ptyManager.spawn(msg.id, { ...spawnOptions, resumeToken: programResume.spawned(msg.id), shellNonce });
        break;
      }
      case 'pty:cancelInput':
        ptyManager.cancelSendInput(msg.id, msg.inputId);
        break;
      case 'pty:sendInput':
        void ptyManager.sendInput(msg.id, msg.events, msg.inputId).then(
          () => post({ type: 'pty:inputDone', requestId: msg.requestId, delivered: true } satisfies ExtensionMessage),
          error => post({ type: 'pty:inputDone', requestId: msg.requestId, error: String(error?.message ?? error) } satisfies ExtensionMessage),
        );
        break;
      case 'pty:input':
        alertedPtys.write(msg.id, msg.data, { userInput: msg.userInput === true });
        break;
      case 'pty:resize':
        ptyManager.resize(msg.id, msg.cols, msg.rows);
        break;
      // Only the owning webview's: another's could resume a PTY it never saw.
      case 'pty:ack':
        if (ownedPtyIds.has(msg.id)) ptyManager.acknowledgeOutput(msg.id, msg.chars);
        break;
      case 'pty:kill':
        release(msg.id);
        // The Session is over: its alert state goes, as a closing panel's does.
        alertManager.remove(msg.id);
        programResume.forget(msg.id);
        ownerPtyStreams.delete(msg.id);
        shellNonces.delete(msg.id);
        exitedSignedNonces.delete(msg.id);
        ptyManager.kill(msg.id);
        break;
      case 'pty:getCwds':
        ptyManager.getCwds(msg.ids).then((cwds) => {
          post({ type: 'pty:cwds', cwds, requestId: msg.requestId } satisfies ExtensionMessage);
        });
        break;
      case 'pty:getOpenPortsMany':
        ptyManager.getOpenPortsMany(msg.ids).then((ports) => {
          post({ type: 'pty:openPortsMany', ports, requestId: msg.requestId } satisfies ExtensionMessage);
        });
        break;
      case 'surface:reserveIds':
        // Above every PTY this extension host holds, too: a sibling panel's
        // restored Surfaces are here before that panel reserves with its floor.
        void reserveSurfaceIds(msg.count, Math.max(msg.floor, maxSurfaceIdNumber(ptyManager.ptyIds()))).then((ids) => {
          post({ type: 'surface:reservedIds', ids, requestId: msg.requestId } satisfies ExtensionMessage);
        });
        break;
      case 'clipboard:readFiles':
        clipboardOps.readClipboardFilePaths()
          .then((paths) => post({
            type: 'clipboard:files', paths: paths.length ? paths : null, requestId: msg.requestId,
          } satisfies ExtensionMessage))
          .catch((err) => {
            log.info(`[clipboard] readFiles failed: ${err?.message ?? err}`);
            post({ type: 'clipboard:files', paths: null, requestId: msg.requestId } satisfies ExtensionMessage);
          });
        break;
      case 'clipboard:readImage':
        clipboardOps.readClipboardImageAsFilePath()
          .then((path) => post({
            type: 'clipboard:image', path, requestId: msg.requestId,
          } satisfies ExtensionMessage))
          .catch((err) => {
            log.info(`[clipboard] readImage failed: ${err?.message ?? err}`);
            post({ type: 'clipboard:image', path: null, requestId: msg.requestId } satisfies ExtensionMessage);
          });
        break;
      case 'clipboard:writeText':
        // VS Code's own API, which reaches the user's clipboard even when this
        // extension host runs remotely. A Thenable, so wrapped for `catch`.
        Promise.resolve(vscode.env.clipboard.writeText(msg.text))
          .then(() => post({ type: 'clipboard:written', requestId: msg.requestId } satisfies ExtensionMessage))
          .catch((err) => {
            const error = String(err?.message ?? err);
            log.info(`[clipboard] writeText failed: ${error}`);
            post({ type: 'clipboard:written', error, requestId: msg.requestId } satisfies ExtensionMessage);
          });
        break;
      case 'dormouse:openExternal': {
        const uri = normalizeExternalUri(msg.uri);
        if (!uri) break;
        void vscode.env.openExternal(vscode.Uri.parse(uri, true)).then(
          (opened) => {
            if (!opened) log.info(`[external-link] openExternal declined: ${uri}`);
          },
          (err) => log.info(`[external-link] openExternal failed: ${err?.message ?? err}`),
        );
        break;
      }
      case 'dormouse:runWorkbenchCommand':
        if (ALLOWED_WORKBENCH_COMMANDS.has(msg.command)) {
          void vscode.commands.executeCommand(msg.command);
        }
        break;
      case 'browser:request':
        // Validated host-side (`parseBrowserRequest`): the request arrives from
        // the webview realm.
        runBrowserRequest(msg.request).then((result) => {
          post({ type: 'browser:result', requestId: msg.requestId, result } satisfies ExtensionMessage);
        });
        break;
      case 'tool:control':
        if (msg.request?.op === 'launch') {
          // A launch id is the PTY owner's to mint, beside its run's key.
          const { id, command } = msg.request;
          const pty = ptyManager.getPtyStatus(id);
          const result: ToolLaunchResult = pty?.alive && typeof command === 'string'
            ? { launch: getOwnerPtyStream(id).toolKeys.mint(command), shell: pty.shell }
            : { launch: null };
          post({ type: 'tool:result', requestId: msg.requestId, result } satisfies ExtensionMessage);
          break;
        }
        toolControl(msg.request as ToolHostRequest).then(
          (result) => post({ type: 'tool:result', requestId: msg.requestId, result } satisfies ExtensionMessage),
          (err) => post({
            type: 'tool:result', requestId: msg.requestId,
            result: { status: 'error', message: err?.message ?? String(err) },
          } satisfies ExtensionMessage),
        );
        break;
      case 'skills:request': {
        // Settings → Agent skills (docs/specs/dor-cli.md -> "Agent Skill").
        let reply: ExtensionMessage;
        try {
          reply = { type: 'skills:result', requestId: msg.requestId, result: agentSkills(msg.request) };
        } catch (err) {
          reply = { type: 'skills:result', requestId: msg.requestId, error: err instanceof Error ? err.message : String(err) };
        }
        post(reply);
        break;
      }
      case 'tool:save':
        // `requestToolSave` never rejects.
        requestToolSave(msg.request, {
          getSaveEndpoint: id => ownsPty(id) ? ownerPtyStreams.get(id)?.toolKeys.saveEndpoint ?? null : null,
          openPortsMany: ptyManager.getOpenPortsMany,
        })
          .then((result) => post({ type: 'tool:saved', requestId: msg.requestId, result } satisfies ExtensionMessage));
        break;
      case 'iframe:createProxyUrl':
        createIframeProxyUrl(
          typeof msg.url === 'string' ? msg.url : '',
          // Validated host-side (`normalizeEmbedderOrigins`); an unusable chain
          // costs the shim, never a wider grant.
          Array.isArray(msg.embedderOrigins) ? msg.embedderOrigins : [],
          // The lease is this webview's: its owner is this router.
          msg.lease === undefined ? undefined : { owner: routerId, id: msg.lease },
          // Read from the policy at each mint, in a window with a Burrow
          // service or without one.
          { allowedNetworks: burrowAllowedNetworks },
        ).then(
          (result) => post({
            type: 'iframe:proxyUrl', requestId: msg.requestId, result,
          } satisfies ExtensionMessage),
          (err) => post({
            type: 'iframe:proxyUrl', requestId: msg.requestId,
            result: { ok: false, reason: 'unreachable', detail: err?.message ?? String(err) },
          } satisfies ExtensionMessage),
        );
        break;
      case 'iframe:releaseProxy':
        if (typeof msg.lease === 'string') releaseIframeProxyLease(routerId, msg.lease);
        break;
      case 'peer:answer': {
        // Every webview answers, so "nobody owns it" settles immediately
        // instead of waiting out the budget — which is the common case when
        // what was asked about actually lives in another window.
        const request = peerRequests.get(msg.requestId);
        if (!request) {
          // Late: the budget already expired and the Burrow rendered a snapshot
          // without whatever this webview owns. Nothing can re-open a settled
          // request, so mark the directory stale instead — the next collect
          // asks again and repairs it. Without this an idle machine never
          // re-collects and the phone's picker stays wrong indefinitely.
          notifyDirectoryChanged();
          break;
        }
        // Deleted before the results are taken, so a duplicate answer from the
        // same webview cannot contribute its panes twice.
        if (!request.pending.delete(router)) break;
        if (Array.isArray(msg.results)) request.results.push(...msg.results);
        if (request.pending.size === 0) request.settle();
        break;
      }
      case 'peer:notify':
        // The directory is the only thing a webview is asked to answer, so the
        // message carries nothing but the fact that its snapshot may differ.
        notifyDirectoryChanged();
        remoteNotifyPeerChange();
        break;
      case 'burrow:command':
        handleBurrowCommand(msg.payload);
        break;
      case 'voice:command':
        handleVoiceCommand(msg.payload).then(
          (result) => post({ type: 'voice:result', requestId: msg.requestId, result } satisfies ExtensionMessage),
          (err) => {
            log.info(`[managed-voice] command failed: ${err?.message ?? err}`);
            post({ type: 'voice:result', requestId: msg.requestId, result: null } satisfies ExtensionMessage);
          },
        );
        break;
      case 'dormouse:themeColors':
        // Webview reports its resolved terminal theme; cache for OSC color replies.
        latestThemeColors = parseTerminalColors(msg) ?? latestThemeColors;
        break;
      case 'dormouse:init': {
        // Webview has (re-)initialized — subscribe to live events.
        // Tear down previous subscriptions first (webview was destroyed and recreated).
        disconnectWebview?.();
        disconnectWebview = connectWebview();
        // Recreated content is a new realm, and holds no iframe view yet.
        alertHost.endRealm(routerId);
        releaseIframeProxyLease(routerId);
        postShown(true);

        // Re-publish the currently-selected shell so split-spawns in the
        // freshly-mounted webview know what to use.
        const selected = options?.getSelectedShell?.();
        if (selected) {
          post({
            type: 'dormouse:selectedShell',
            shell: selected.shell,
            args: selected.args,
          } satisfies ExtensionMessage);
        }

        // Every init lists what this router owns, a panel's too: a panel's
        // document is reloaded under the same router when VS Code moves it to
        // another window, and an empty list would have it cold-restore over
        // its own live PTYs. A brand-new webview owns nothing yet, so it is
        // listed none.
        // Snapshot the IDs owned before claiming orphans, to re-serve them below
        const previouslyOwned = new Set(ownedPtyIds);

        const ptys = ptyManager.getBufferedPtys();
        const reconnectable = new Map<string, { alive: boolean; exitCode?: number; shell?: string }>();

        // Re-serve PTYs this router already owns (webview content was recreated,
        // e.g. WebviewView collapsed then re-expanded — resolveWebviewView is NOT
        // called again, so the same router persists with its owned IDs still set)
        for (const id of previouslyOwned) {
          const info = ptys.get(id);
          if (info) {
            reconnectable.set(id, info);
          }
        }

        // Also claim the PTYs a disposed view left unowned.
        for (const [id, info] of ptys) {
          if (adoptOrphans && !globalOwnedPtyIds.has(id)) {
            claim(id);
            reconnectable.set(id, info);
          }
        }

        const list: ExtensionMessage = {
          type: 'pty:list',
          ptys: Array.from(reconnectable.entries()).map(([id, info]) => ({
            id, alive: info.alive, exitCode: info.exitCode, shell: info.shell,
            ...(ptyManager.auxPtys.has(id) ? { aux: ptyManager.auxPtys.get(id) } : {}),
          })),
        };
        post(list);
        // The replays re-deliver what this webview's acknowledgements were owed for.
        ptyManager.resetOutputFlow([...reconnectable.keys()]);
        for (const [id] of reconnectable) {
          // The whole retained history, for a router that kept the PTY and for
          // one adopting it alike: an adoption that drained a buffer would
          // leave the next adopter only the output since.
          // One per listed PTY, empty or not: the collector finishes on a
          // replay for each, and would otherwise wait out its timeout.
          // Read signed throughout when its shell has signed (`parseReplay`).
          post({ type: 'pty:replay', id, data: ptyManager.getScrollback(id) ?? '', ...replayExtras(ownerPtyStreams.get(id), exitedSignedNonces.get(id)) } satisfies ExtensionMessage);
        }
        for (const [id] of reconnectable) {
          const alertState = alertManager.getState(id);
          log.info(`[alert-reconnect] ${id}: sending ${alertState.status} (todo=${alertState.todo})`);
          post({ type: 'alert:state', id, ...alertState } satisfies ExtensionMessage);
        }
        break;
      }
      case 'dormouse:flushSessionSaveDone':
        // The webview has sent its snapshot, but workspaceState.update may still
        // be writing it. Keep the existing deadline while awaiting those writes
        // so deactivate's subsequent refresh reads the completed snapshot.
        void pendingSave.then(() => resolveFlushRequest(msg.requestId));
        break;
      case 'dormouse:saveState':
        // Preserve snapshot order even when a host persistence callback is async.
        pendingSave = pendingSave.then(() => options?.onSaveState?.(msg.state)).catch((error) => {
          log.error('[session] save failed:', String(error));
        });
        break;
      case 'dor:controlResponse':
        ptyManager.respondDorControl({
          requestId: msg.requestId,
          ok: msg.ok,
          result: msg.result,
          error: msg.error,
        });
        break;

      case 'alert:command':
        alertHost.handle(routerId, msg.command, realm);
        break;
    }
  });

  const router = {
    flushSessionSave,
    ownsPty,
    forwardDorControlRequest,
    send(message: ExtensionMessage) {
      if (disposed) return;
      void post(message);
    },
    ask(requestId: string, op: string, params: unknown) {
      if (disposed) return;
      void post({ type: 'peer:ask', requestId, op, params } satisfies ExtensionMessage);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      activeRouters.delete(router);
      // One fewer webview to ask means the directory's answer changed, even if
      // no surface did.
      notifyDirectoryChanged();
      remoteNotifyPeerChange();
      // A webview that goes away mid-fan-out must not hold the answer open.
      for (const request of peerRequests.values()) {
        if (!request.pending.delete(router)) continue;
        if (request.pending.size === 0) request.settle();
      }
      alertHost.endRealm(routerId);
      releaseIframeProxyLease(routerId);
      shownDisposable?.dispose();
      removeAlertSettingsListener();
      resolveAllFlushRequests();
      disconnectWebview?.();
      disconnectWebview = null;
      const toKill = killOnDispose ? [...ownedPtyIds] : [];
      // The PTYs a view leaves running are owed nothing by anyone now.
      if (!killOnDispose) ptyManager.resetOutputFlow([...ownedPtyIds]);
      for (const id of ownedPtyIds) {
        if (!killOnDispose) globalOwnedPtyIds.delete(id);
        if (killOnDispose) {
          ownerPtyStreams.delete(id);
          shellNonces.delete(id);
          exitedSignedNonces.delete(id);
        }
      }
      ownedPtyIds.clear();
      messageDisposable.dispose();
      for (const id of toKill) {
        try { ptyManager.kill(id); }
        finally {
          globalOwnedPtyIds.delete(id);
          // A killed Session's alert state goes, as on `pty:kill`.
          alertManager.remove(id);
        }
      }
    },
  };

  activeRouters.add(router);
  notifyDirectoryChanged();
  remoteNotifyPeerChange();
  return router;
}
