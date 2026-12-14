import { SEND_INPUT_TIMEOUT_MS, type PtyInputEvent } from '../../dor/src/input-events';
import type { AuxIdentity, TerminalContextRequest, TerminalContextInfo } from '../../lib/src/lib/terminal-context-types';
import { fork, ChildProcess } from 'child_process';
import * as path from 'path';
import * as vscode from 'vscode';
import { randomBytes } from 'crypto';
import { log } from './log';
import type { DorControlCancelPayload, DorControlRequestPayload, DorControlResponsePayload } from '../../dor/src/protocol';
import type { OpenPort } from '../../lib/src/lib/platform/types';
import { openPortRequestTimeoutMs, TERMINAL_CONTEXT_CHILD_TIMEOUT_MS } from '../../lib/src/lib/platform/types';
import { sliceSince } from '../../lib/src/host/replay-buffer';
import { createPtyFlowControl } from '../../lib/src/host/pty-flow-host';

const { resolveDefaultShell } = require('../../standalone/sidecar/windows-system.js') as {
  resolveDefaultShell(): string;
};

export interface PtyCallbacks {
  onData(id: string, data: string): void;
  /** One OSC 367 body pty-core took out of `id`'s output, in order with `onData`. */
  onToolMessage?(id: string, body: string): void;
  onExit(id: string, exitCode: number): void;
}

export interface PtySpawnOptions {
  aux?: AuxIdentity;
  cols?: number;
  rows?: number;
  cwd?: string;
  shell?: string;
  args?: string[];
  /** This generation's `OSC7577_TOKEN`, from `ProgramResume.spawned`. */
  resumeToken?: string;
  /** The nonce this generation's integrated shell signs its boundaries with. */
  shellNonce?: string;
}

// The pty host forwards the dor wire payloads verbatim over IPC.
export type DorControlRequest = DorControlRequestPayload;
export type DorControlResponse = DorControlResponsePayload;
export type DorControlCancel = DorControlCancelPayload;

interface PtyBufferEntry {
  scrollbackChunks: string[];
  scrollbackChars: number;
  /** Every char ever buffered for this pane, never decremented by a trim — so it
   *  is a stable coordinate space for marking a position in the stream, which
   *  `scrollbackChars` is not once the cap starts evicting. */
  receivedChars: number;
  alive: boolean;
  exitCode?: number;
  /** The shell executable this PTY started. */
  shell?: string;
}

const MAX_BUFFER_CHARS = 1_000_000;
const ptyBuffers = new Map<string, PtyBufferEntry>();
// Tombstones: a killed id is never resumable, so late output the child still
// sends for it must not recreate a buffer. Cleared when `spawn` reuses the id.
const killedPtyIds = new Set<string>();

function trimChunks(chunks: string[], totalChars: number): number {
  while (totalChars > MAX_BUFFER_CHARS && chunks.length > 1) {
    const removed = chunks.shift()!;
    totalChars -= removed.length;
  }
  if (totalChars > MAX_BUFFER_CHARS) {
    chunks[0] = chunks[0].slice(-MAX_BUFFER_CHARS);
    totalChars = MAX_BUFFER_CHARS;
  }
  return totalChars;
}

function createBufferEntry(alive: boolean, exitCode?: number, shell?: string): PtyBufferEntry {
  return {
    scrollbackChunks: [],
    scrollbackChars: 0,
    receivedChars: 0,
    alive,
    exitCode,
    shell,
  };
}

function bufferData(id: string, data: string): void {
  if (killedPtyIds.has(id)) return;
  let entry = ptyBuffers.get(id);
  if (!entry) {
    entry = createBufferEntry(true);
    ptyBuffers.set(id, entry);
  }
  entry.scrollbackChunks.push(data);
  entry.scrollbackChars += data.length;
  entry.receivedChars += data.length;
  entry.scrollbackChars = trimChunks(entry.scrollbackChunks, entry.scrollbackChars);
}

function bufferExit(id: string, exitCode: number): void {
  if (killedPtyIds.has(id)) return;
  let entry = ptyBuffers.get(id);
  if (!entry) {
    entry = createBufferEntry(false, exitCode);
    ptyBuffers.set(id, entry);
    return;
  }
  entry.alive = false;
  entry.exitCode = exitCode;
}

export function getBufferedPtys(): Map<string, { alive: boolean; exitCode?: number; shell?: string }> {
  const result = new Map<string, { alive: boolean; exitCode?: number; shell?: string }>();
  for (const [id, entry] of ptyBuffers) {
    result.set(id, { alive: entry.alive, exitCode: entry.exitCode, shell: entry.shell });
  }
  return result;
}

/** Every PTY id this extension host holds, alive or exited but not killed. */
export function ptyIds(): Iterable<string> {
  return ptyBuffers.keys();
}

/**
 * Every PTY this extension host still has alive. An exited one stays buffered
 * until `kill()`, but can neither take a `^C` nor exit again, so no teardown
 * step should wait on it.
 */
export function liveIds(): string[] {
  return [...ptyBuffers].filter(([, entry]) => entry.alive).map(([id]) => id);
}

/**
 * The current lifetime record for one PTY, without copying every buffer entry.
 * Natural exits remain recorded until the pane is disposed or a new generation
 * is spawned under the id, so a late stream subscription can close the
 * resolve-to-subscribe race in the Burrow.
 */
export function getPtyStatus(id: string): { alive: boolean; exitCode?: number; shell?: string } | undefined {
  const entry = ptyBuffers.get(id);
  return entry ? { alive: entry.alive, exitCode: entry.exitCode, shell: entry.shell } : undefined;
}

/**
 * Whether this extension host holds a PTY under that id — alive or exited, but
 * not killed. Windows that cold restore duplicated hold the same ids, so this
 * is how the peer link tells one of its own terminals from a sibling window's
 * that happens to share the id (`peer-link.ts`).
 */
export function hasPty(id: string): boolean {
  return ptyBuffers.has(id);
}

export function getScrollback(id: string): string | null {
  const entry = ptyBuffers.get(id);
  if (!entry || entry.scrollbackChunks.length === 0) return null;
  return entry.scrollbackChunks.join('');
}

/**
 * A mark in the pane's output stream, cheap enough to take on every poll tick:
 * `receivedChars` is maintained exactly by `bufferData`, so a caller watching a
 * pane for growth pays nothing instead of a ~1MB `join()`.
 *
 * Counts everything ever received, NOT what is currently buffered. A pane at the
 * 1MB cap — precisely the long-running agent pane recovery cares about — holds
 * `scrollbackChars` pinned at the cap while output keeps flowing, so a buffer
 * length is neither a usable growth signal nor a usable offset there.
 */
export function getScrollbackReceived(id: string): number {
  return ptyBuffers.get(id)?.receivedChars ?? 0;
}

/**
 * The output received after a `getScrollbackReceived` mark, clamped to what the
 * bounded buffer still holds. Joins only the chunks that span the mark, so
 * repeatedly reading a pane's recent tail costs the tail, not the buffer.
 */
export function getScrollbackSince(id: string, mark: number): string {
  const entry = ptyBuffers.get(id);
  if (!entry) return '';
  return sliceSince(entry.scrollbackChunks, entry.scrollbackChars, entry.receivedChars, mark);
}

let child: ChildProcess | null = null;
let childReady = false;
let pendingMessages: any[] = [];
const callbackSet = new Set<PtyCallbacks>();
const dorControlRequestListeners = new Set<(request: DorControlRequest) => void>();
const dorControlCancelListeners = new Set<(cancel: DorControlCancel) => void>();
// The socket path is chosen by the pty-host, not here: it has to land in a
// hardened per-user directory (POSIX) or under an unguessable pipe name
// (Windows), and only the process that binds it knows whether it came up. The
// host reports it back through the spawn env — see pty-host.js and
// docs/specs/dor-cli.md.
const dorControlToken = randomBytes(24).toString('hex');

// Always run the pty host under the editor's own Node — Electron's bundled
// runtime (process.execPath, run as Node via ELECTRON_RUN_AS_NODE, which
// Electron's `child_process.fork` sets in the child's environment). VSCode's
// integrated terminal drives node-pty against Electron the same way, and
// node-pty ships N-API prebuilds that load across runtimes, so there's no need
// to hunt for a user-installed system Node — which was unreliable and, on
// Windows, caused multi-second fork stalls.
function resolveNodeBinary(): string {
  return process.execPath;
}

// The runtime env is constant for the life of the extension host (it depends
// only on the fixed extension path and module-level socket/token), so compute
// it once and reuse it across every PTY spawn rather than rebuilding the paths.
let dorRuntimeEnvCache: { path: string; env: Record<string, string> } | null = null;

// What this VS Code window has open: the `.code-workspace` file when one is
// loaded (an untitled workspace has no on-disk file, so fall through), else the
// first workspace folder. Effectively constant per window — switching folder or
// workspace file reloads the extension host.
function resolveHostWorkspace(): string | undefined {
  const workspaceFile = vscode.workspace.workspaceFile;
  if (workspaceFile?.scheme === 'file') return workspaceFile.fsPath;
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

export function getDorRuntimeEnv(extensionPath: string): Record<string, string> {
  if (dorRuntimeEnvCache?.path === extensionPath) return dorRuntimeEnvCache.env;
  const dorCliRoot = path.join(extensionPath, 'dor-cli');
  const hostWorkspace = resolveHostWorkspace();
  const env = {
    DORMOUSE_HOST: 'vscode',
    ...(hostWorkspace ? { DORMOUSE_HOST_WORKSPACE: hostWorkspace } : {}),
    DORMOUSE_NODE: resolveNodeBinary(),
    DORMOUSE_CLI_BIN: path.join(dorCliRoot, 'bin'),
    DORMOUSE_CLI_JS: path.join(dorCliRoot, 'dist', 'dor.js'),
    // OSC 633 shell-integration scripts, copied next to the bundled pty-host by
    // the build (see package.json `build`). Mirrors how DORMOUSE_CLI_BIN is set.
    DORMOUSE_SHELL_INTEGRATION_DIR: path.join(extensionPath, 'dist', 'shell-integration'),
  };
  dorRuntimeEnvCache = { path: extensionPath, env };
  return env;
}

// No PTY in a retired child can still be live. Retain its transcripts for
// resume, and report exit just as if the child had delivered each PTY's final event.
function retireChild(retired: ChildProcess, code: number | null): void {
  if (child !== retired) return;
  log.error(`pty-host exited unexpectedly (code ${code})`);
  child = null;
  childReady = false;
  pendingMessages = [];
  shellsCache = null;
  const exitedIds: string[] = [];
  const exitCode = code ?? 1;
  for (const [id, entry] of ptyBuffers) {
    if (!entry.alive) continue;
    entry.alive = false;
    entry.exitCode = exitCode;
    exitedIds.push(id);
  }
  // Callbacks may synchronously spawn a replacement. Finish retiring this
  // generation before notifying, and never iterate its replacement's buffers.
  for (const id of exitedIds) {
    for (const cb of callbackSet) cb.onExit(id, exitCode);
  }
}

function ensureChild(extensionPath: string): ChildProcess {
  // Node closes a child's channel apart from, and often before, its exit, which
  // a replacement forked meanwhile would ignore: retire it now instead.
  if (child && !child.connected) retireChild(child, child.exitCode);
  // An exit callback may already have forked the replacement.
  if (child && child.connected) return child;

  const hostScript = path.join(extensionPath, 'dist', 'pty-host.js');
  const dorEnv = getDorRuntimeEnv(extensionPath);
  const nodePath = dorEnv.DORMOUSE_NODE;

  child = fork(hostScript, [], {
    // Our own install, never the inherited cwd, which may be a workspace
    // folder: Windows looks a bare program name up there before `PATH`
    // (docs/specs/security-local.md -> "Spawned programs").
    cwd: extensionPath,
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    execPath: nodePath,
    execArgv: [], // clear --inspect flags inherited from VSCode debug
    env: {
      ...process.env,
      ...dorEnv,
      // Only the fork gets the token; `getDorRuntimeEnv` deliberately omits it,
      // so it reaches a shell only after pty-host.js has a listening socket to
      // pair it with.
      DORMOUSE_CONTROL_TOKEN: dorControlToken,
    },
  });

  childReady = false;
  const launchedChild = child;

  child.on('message', (msg: any) => {
    // A retired child's queued output must not enter a replacement's buffers.
    if (child !== launchedChild) return;
    if (msg.type === 'ready') {
      log.info('pty-host ready');
      childReady = true;
      for (const queued of pendingMessages) {
        child?.send(queued);
      }
      pendingMessages = [];
    } else if (msg.type === 'data') {
      bufferData(msg.id, msg.data);
      for (const cb of callbackSet) cb.onData(msg.id, msg.data);
    } else if (msg.type === 'tool') {
      for (const cb of callbackSet) cb.onToolMessage?.(msg.id, msg.body);
    } else if (msg.type === 'exit') {
      bufferExit(msg.id, msg.exitCode);
      for (const cb of callbackSet) cb.onExit(msg.id, msg.exitCode);
    } else if (msg.type === 'inputWritten') {
      // A queued slice of input written late, as a paced `dor send` writes.
      outputFlow.input(msg.id);
    } else if (msg.type === 'error') {
      log.error(`PTY error for ${msg.id}:`, msg.message);
    } else if (msg.type === 'dor:controlRequest') {
      for (const listener of dorControlRequestListeners) {
        listener({
          requestId: msg.requestId,
          surfaceId: msg.surfaceId,
          auxParentId: msg.auxParentId,
          method: msg.method,
          params: msg.params,
          timeoutMs: msg.timeoutMs,
        });
      }
    } else if (msg.type === 'dor:controlCancel') {
      for (const listener of dorControlCancelListeners) {
        listener({ requestId: msg.requestId });
      }
    }
  });

  child.on('exit', (code) => retireChild(launchedChild, code));

  child.stderr?.on('data', (data: Buffer) => {
    log.error(`pty-host stderr: ${data.toString().trim()}`);
  });

  return child;
}

let extensionPath_ = '';

export function setExtensionPath(p: string): void {
  extensionPath_ = p;
}

export function addCallbacks(cb: PtyCallbacks): () => void {
  callbackSet.add(cb);
  return () => { callbackSet.delete(cb); };
}

export function onDorControlRequest(listener: (request: DorControlRequest) => void): () => void {
  dorControlRequestListeners.add(listener);
  return () => { dorControlRequestListeners.delete(listener); };
}

// The control server gave up on a request (the `dor` client hung up, or the
// server's own deadline fired). The webview holding it must hear so it can
// release what the handler armed.
export function onDorControlCancel(listener: (cancel: DorControlCancel) => void): () => void {
  dorControlCancelListeners.add(listener);
  return () => { dorControlCancelListeners.delete(listener); };
}

export function respondDorControl(response: DorControlResponse): void {
  if (!child?.connected) return;
  child.send({ type: 'dor:controlResponse', ...response });
}

function sendToChild(msg: any): void {
  ensureChild(extensionPath_);
  if (childReady) {
    child?.send(msg);
  } else {
    pendingMessages.push(msg);
  }
}

/**
 * Output flow control (docs/specs/transport.md -> "Output flow control"),
 * counted here, where the webview's share of each chunk is posted, and carried
 * out in the child, where node-pty runs. A child that is gone has nothing to
 * pause, and is never forked for it.
 */
const outputFlow = createPtyFlowControl({
  pause: (id) => sendToLiveChild({ type: 'pause', id }),
  resume: (id) => sendToLiveChild({ type: 'resume', id }),
});

/**
 * Send a message about one existing PTY. A child that is gone owns none, so
 * one is never forked just to deliver it.
 */
function sendToLiveChild(msg: { type: string; id: string; [field: string]: unknown }): void {
  if (!child?.connected) return;
  if (childReady) child.send(msg);
  else pendingMessages.push(msg);
}

/** `chars` of `id`'s live output were just posted to its webview as `pty:data`. */
export function sentOutput(id: string, chars: number): void {
  outputFlow.sent(id, chars);
}

/** The owning webview's acknowledgement; malformed counts are ignored. */
export function acknowledgeOutput(id: string, chars: unknown): void {
  outputFlow.acknowledge(id, chars);
}

/** Forgive what `ids`' webview owes and resume them: it re-initialized or went away. */
export function resetOutputFlow(ids: readonly string[]): void {
  outputFlow.reset(ids);
}

export const auxPtys = new Map<string, AuxIdentity>();

export function spawn(id: string, options?: PtySpawnOptions): void {
  if (options?.aux) auxPtys.set(id, options.aux);
  else auxPtys.delete(id);
  killedPtyIds.delete(id);
  // What the id owed was the replaced generation's, which ends whether or
  // not the spawn succeeds.
  outputFlow.reset([id]);
  // The fork inherits this process's environment, so its default shell too.
  ptyBuffers.set(id, createBufferEntry(true, undefined, options?.shell ?? resolveDefaultShell()));
  const dorEnv = getDorRuntimeEnv(extensionPath_);
  sendToChild({
    type: 'spawn',
    id,
    cols: options?.cols || 80,
    rows: options?.rows || 30,
    cwd: options?.cwd,
    shell: options?.shell,
    args: options?.args,
    env: dorEnv,
    aux: options?.aux,
    resumeToken: options?.resumeToken,
    shellNonce: options?.shellNonce,
  });
}

export interface ShellEntry {
  name: string;
  path: string;
  args: string[];
}

let shellsCache: Promise<ShellEntry[]> | null = null;

/**
 * One correlated round trip to the PTY host child; rejects on timeout, or as
 * soon as the child exits, since an exited child can never answer.
 */
function requestChild<T>(message: Record<string, unknown>, matches: (msg: any) => boolean, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    // Fork the child before attaching the listener: on the cold path `child`
    // is null until then and the handler would never be registered.
    const target = ensureChild(extensionPath_);
    const stopListening = () => {
      clearTimeout(timeout);
      target.off('message', handler);
      target.off('exit', onExit);
    };
    const timeout = setTimeout(() => {
      stopListening();
      reject(new Error('PTY host request timed out'));
    }, timeoutMs);
    const handler = (msg: any) => {
      if (!matches(msg)) return;
      stopListening();
      resolve(msg);
    };
    const onExit = () => {
      stopListening();
      reject(new Error('PTY host exited'));
    };
    target.on('message', handler);
    target.on('exit', onExit);
    sendToChild(message);
  });
}

export function getAvailableShells(): Promise<ShellEntry[]> {
  if (shellsCache) return shellsCache;
  const requestId = `shells-${Date.now()}`;
  const pending = requestChild<{ shells?: ShellEntry[] }>({ type: 'getShells', requestId }, (msg) => msg.type === 'shells' && msg.requestId === requestId, 15000)
    .then((msg) => msg.shells || [], () => []);
  shellsCache = pending;
  // Don't pin an empty result in the cache — lets a subsequent call retry
  // if the first one timed out or the child was still warming up.
  void pending.then((shells) => {
    if (shells.length === 0 && shellsCache === pending) shellsCache = null;
  });
  return pending;
}

let contextSequence = 0;
export function terminalContext(request: TerminalContextRequest): Promise<TerminalContextInfo> {
  const requestId = `context-${++contextSequence}`;
  return requestChild<TerminalContextInfo>({ type: 'context', request, requestId }, (msg) => msg.type === 'context' && msg.requestId === requestId, TERMINAL_CONTEXT_CHILD_TIMEOUT_MS)
    .then((result) => {
      if (!result.error && request.op === 'promote') {
        if (request.restore) auxPtys.set(request.id, request.restore);
        else auxPtys.delete(request.id);
      }
      return result;
    });
}

export function cancelSendInput(id: string, inputId: string): void {
  sendToLiveChild({ type: 'cancelInput', id, inputId });
}

let inputSequence = 0;
export async function sendInput(id: string, events: readonly PtyInputEvent[], inputId: string): Promise<void> {
  outputFlow.input(id);
  if (!child?.connected) throw new Error('PTY host exited');
  const requestId = `input-${++inputSequence}`;
  const result = await requestChild<{ delivered?: boolean; error?: string }>(
    { type: 'sendInput', id, events, inputId, requestId }, msg => msg.type === 'inputDone' && msg.requestId === requestId, SEND_INPUT_TIMEOUT_MS,
  );
  if (!result?.delivered) throw new Error(result?.error ?? 'PTY input delivery was not acknowledged');
}

let cwdsSequence = 0;
/**
 * Every id's cwd from one pty-host scan, so a save of N panes spawns one
 * process scan rather than N. Bounded like standalone's `pty_get_cwds`.
 */
export function getCwds(ids: string[], timeoutMs = 2000): Promise<Record<string, string | null>> {
  const requestId = `cwds-${++cwdsSequence}`;
  return requestChild<{ cwds?: Record<string, string | null> }>({ type: 'getCwds', ids, requestId }, (msg) => msg.type === 'cwds' && msg.requestId === requestId, timeoutMs)
    .then((msg) => msg.cwds || {}, () => ({}));
}

let openPortsSequence = 0;
/** Every id's ports from one pty-host scan (`docs/specs/transport.md` -> "Port scan deadlines"). */
export function getOpenPortsMany(ids: string[]): Promise<Record<string, OpenPort[]>> {
  const requestId = `ports-${++openPortsSequence}`;
  return requestChild<{ ports?: Record<string, OpenPort[]> }>({ type: 'getOpenPortsMany', ids, requestId }, (msg) => msg.type === 'openPortsMany' && msg.requestId === requestId, openPortRequestTimeoutMs(ids.length))
    .then((msg) => msg.ports || {}, () => ({}));
}

export function write(id: string, data: string): void {
  // On Windows a paused PTY must be read for its input to arrive.
  outputFlow.input(id);
  sendToLiveChild({ type: 'input', id, data });
}

export function resize(id: string, cols: number, rows: number, repaint?: boolean): void {
  sendToLiveChild({ type: 'resize', id, cols, rows, repaint });
}

export function kill(id: string): void {
  auxPtys.delete(id);
  killedPtyIds.add(id);
  ptyBuffers.delete(id);
  outputFlow.forget(id);
  sendToLiveChild({ type: 'kill', id });
}

let ackRequestSeq = 0;

/**
 * Fire-and-wait for a whole-host pty-host operation: send `msg`, resolve on the
 * matching ack, and resolve anyway once `timeoutMs` elapses. Nothing on a
 * teardown path may wait unbounded, and every one of these runs on one.
 *
 * Acks are correlated by request id, not merely by type, precisely *because* the
 * timeout exists: a timed-out call's ack still arrives afterwards, and a
 * type-only match let that stale reply resolve the next call the instant it was
 * issued. The caller would then act on an interrupt whose `^C` had not been
 * written yet — deciding the next second press against a state that never
 * happened. The pty-host echoes `requestId` on both acks.
 *
 * Sent through the ready queue like every other message, so it reaches the
 * child behind any spawn still queued there and finds that PTY. A child that
 * exits first can never ack, so its exit ends the wait too.
 */
function awaitChildAck(msg: Record<string, unknown>, ackType: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const target = child;
    if (!target?.connected) { resolve(); return; }
    const requestId = `ack-${++ackRequestSeq}`;
    const finish = () => {
      clearTimeout(timeout);
      target.off('message', handler);
      target.off('exit', finish);
      resolve();
    };
    const timeout = setTimeout(finish, timeoutMs);
    const handler = (reply: any) => {
      if (reply.type === ackType && reply.requestId === requestId) finish();
    };
    target.on('message', handler);
    target.on('exit', finish);
    sendToChild({ ...msg, requestId });
  });
}

/**
 * Send one `^C` to the named PTYs. Whether a second press follows is the caller's
 * decision, per PTY — codex and claude want opposite things and a blanket second
 * press destroys codex's hint (docs/specs/transport.md).
 */
export function interrupt(ids: string[], timeoutMs = 400): Promise<void> {
  // The recovery capture reads what each agent prints here, and VS Code may
  // already be tearing the webviews down: none may hold its PTY paused.
  outputFlow.reset(ids);
  return awaitChildAck({ type: 'interrupt', ids }, 'interruptDone', timeoutMs);
}

/**
 * Gracefully stop every PTY this extension host still has alive and wait for
 * their exits and final output (docs/specs/transport.md -> Graceful shutdown).
 * `pty-core` only ever kills an explicit set, so the ids are named here: this
 * pty-host serves one window, and every live PTY in it is ours.
 */
export function gracefulKillLive(timeoutMs = 2000): Promise<void> {
  // Extra margin beyond the pty-host's own timeout: it acknowledges up to
  // ~600 ms past its deadline (ticks, the wait for a SIGKILLed shell's exit,
  // `SIGKILL_EXIT_WAIT_MS` in pty-core.js, and a grace tick).
  return awaitChildAck({ type: 'gracefulKill', ids: liveIds(), timeout: timeoutMs }, 'gracefulKillDone', timeoutMs + 1000);
}

export function killAll(): void {
  ptyBuffers.clear();
  killedPtyIds.clear();
  if (child?.connected) {
    child.send({ type: 'killAll' });
    child.kill();
    child = null;
  }
}
