#!/usr/bin/env node
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { AGENT_BROWSER_SOCKET_DIR_ENV, BROWSER_REQUEST_TIMEOUT_MS, sessionForKey } from 'dor-lib-common/browser-providers';
import { treeKillCommand } from 'dor-lib-common';
// cross-spawn, not node:child_process: this script spawns `dor` and
// `agent-browser`, which are `.cmd` shims on Windows that a bare-name spawn
// can't resolve (ENOENT) and Node >=22 won't run directly (EINVAL). cross-spawn
// handles both and is a no-op on POSIX. See docs/specs/dor-cli.md.
import { spawn } from 'cross-spawn';
import { createInterface } from 'node:readline';
// The bridge's security boundary, in its own module so it is testable —
// see standalone/scripts/dev-host-guard.test.mjs.
import { corsHeaders, isAuthorized } from './dev-host-guard.mjs';
import { serveSequence } from '@dor-tools/api/osc';
import { tellHost } from '@dor-tools/scaffold/server';
// Worktree identity and the Vite server this harness shares with the native
// dev runner (`dev-standalone.mjs`).
import { repoRoot, standaloneDir, startDevVite, worktreeId } from './dev-run.mjs';
// The id grammar and the block cap the real hosts use, type-stripped by Node.
import { surfaceIdFor, workspaceIdFor, workspaceIdNumber } from '../../dor/src/protocol.ts';
import { ID_RESERVE_MAX_BLOCK, openPortRequestTimeoutMs } from '../../lib/src/lib/platform/types.ts';
import { writeJsonAtomic } from '../../lib/src/host/atomic-json-file.ts';

const sidecarDir = path.join(standaloneDir, 'sidecar');
const sidecarScript = path.join(sidecarDir, 'main.js');
const dorBinDir = path.join(sidecarDir, 'dor-cli', 'bin');
const dorEntrypoint = path.join(sidecarDir, 'dor-cli', 'dist', 'dor.js');
// Bind port 0 directly: probing and then releasing a free port races other runs.
let hostPort = Number(process.env.DORMOUSE_BROWSER_DEV_HOST_PORT || 0);
const worktreeKey = `innerdogfood-${await worktreeId()}`;
const browserSession = process.env.DORMOUSE_BROWSER_DEV_AB_SESSION || sessionForKey(worktreeKey);
const insideDormouse = Boolean(process.env.DORMOUSE_SURFACE_ID);
// Only the token: the sidecar picks the control socket path itself (hardened
// per-user directory on POSIX, unguessable pipe name on Windows) and reports it
// on its own stderr as `[dor-control] listening on …`, which this harness
// forwards. See docs/specs/security-local.md -> "The dor control socket".
//
// A real bearer credential: it goes into the environment of every shell this
// harness spawns, and holding it is full access to the `dor` control API
// (spawn panes, inject keystrokes, read scrollback). `Math.random()` is a
// predictable PRNG and was never appropriate for it. Same construction as the
// production hosts (`vscode-ext/src/pty-manager.ts`).
const controlToken = randomBytes(24).toString('hex');
// A second, separate credential, deliberately not `controlToken`: that one is
// the `dor` control-API bearer and is handed to every shell this harness
// spawns, so anything running in a dev terminal already holds it. This one
// gates the HTTP bridge below, which is a strictly smaller circle — only the
// dev page gets it, via the URL baked into `VITE_DORMOUSE_BROWSER_DEV_HOST`.
// Overloading one token would hand the bridge to every spawned shell for free.
const bridgeToken = randomBytes(24).toString('hex');
let viteOrigin;
// The Burrow persists its enrollment + ACL here, under the harness's own
// temp dir so a dev run never touches the installed app's state.
const stateDir = path.join(os.tmpdir(), `dormouse-${process.pid}-browser-state`);
// The inner app's own agent-browser daemons. It names managed sessions
// `dormouse.<workspace>.<key>` exactly as the installed app does, and every
// agent-browser shares one socket directory by default, so without this the
// inner app's workspace:1 `default` browser is the installed app's. Under the
// short `/tmp`, not macOS's long `os.tmpdir()`: socket paths cap near 104 bytes.
const agentBrowserDir = mkdtempSync(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'dab-'));

const pending = new Map();
/** Window label → its pages' event streams (several while a reload overlaps). */
const sseClients = new Map();
let sidecar;
let vite;
let hostServer;
let browser;
let shuttingDown = false;
let requestSeq = 0;

function log(message) {
  console.error(`[innerdogfood] ${message}`);
}

function sendSse(res, event, data) {
  const payload = JSON.stringify(data);
  res.write(`event: ${event}\n`);
  for (const line of payload.split(/\r?\n/)) res.write(`data: ${line}\n`);
  res.write('\n');
}

function broadcast(event, data) {
  for (const clients of sseClients.values()) for (const client of clients) sendSse(client, event, data);
}

function sendTo(label, event, data) {
  for (const client of sseClients.get(label) ?? []) sendSse(client, event, data);
}

// ── Windows ─────────────────────────────────────────────────────────────────
// Each page names itself with `?window=` (`main` when absent) and is routed as
// Rust routes that window (`route` in standalone/src-tauri/src/routing.rs),
// minus Workspace transfers, which the harness has no way to start. A page's
// PTYs outlive its event stream: a reload resumes them.
const WINDOW_LABEL = /^(main|ws-[1-9][0-9]{0,5})$/;
function windowOf(url) {
  const asked = url.searchParams.get('window');
  return asked && WINDOW_LABEL.test(asked) ? asked : 'main';
}
/** PTY id → the window that spawned it; forgotten at kill (`pty_kill` in lib.rs). */
const owners = new Map();
/** Window label → its reported Workspaces (`workspaces::Registry`). */
const registry = new Map();
/** Most recently focused first; a window seen but never focused is appended. */
const focusOrder = [];
/** Which window took each outstanding `dor` request, for its cancel. */
const dorTargets = new Map();
/** Every window a page has opened as, for the Burrow's ask collector. Never
 *  shrinks: a reload is the same window coming back. */
const knownWindows = new Set();

function noteWindow(label) {
  if (!focusOrder.includes(label)) focusOrder.push(label);
  if (knownWindows.has(label)) return;
  knownWindows.add(label);
  writeSidecar('burrow:windows', { labels: [...knownWindows] });
}
function touchFocus(label) {
  const at = focusOrder.indexOf(label);
  if (at >= 0) focusOrder.splice(at, 1);
  focusOrder.unshift(label);
}
const ownedBy = (label) => [...owners].filter(([, owner]) => owner === label).map(([id]) => id);

/** `workspaces::window_of`: an exact id first, then a name held by exactly one window. */
function windowOfWorkspace(target) {
  let id = '';
  let name = null;
  if (target.startsWith('workspace-name:')) name = target.slice('workspace-name:'.length) || null;
  else if (/^workspace:[^\s\ufeff]+$/.test(target)) id = target;
  if (id) for (const [label, entries] of registry) if (entries.some((entry) => entry.id === id)) return label;
  if (!name) return null;
  const holders = [...registry].filter(([, entries]) => entries.some((entry) => entry.name === name));
  return holders.length === 1 ? holders[0][0] : null;
}

const BROADCAST = { kind: 'broadcast' };
const DROP = { kind: 'drop' };
const to = (label) => ({ kind: 'to', label });
const ownerOf = (id) => (owners.has(id) ? to(owners.get(id)) : DROP);
const str = (value) => (typeof value === 'string' ? value : undefined);

/** A JS port of Rust's `route`, without the mid-transfer states. An id no
 *  window owns is dropped, never broadcast. */
function route(event, data) {
  const id = str(data?.id);
  switch (event) {
    case 'pty:data': case 'terminal:semanticEvents': case 'terminal:toolEvents': case 'terminal:clipboardOffer':
    case 'pty:marked': case 'pty:exit':
      return id ? ownerOf(id) : BROADCAST;
    case 'terminal:clientInput':
      return id ? ownerOf(id) : DROP;
    case 'pty:replay':
      if (str(data?.forWindow)) return to(data.forWindow);
      return id ? ownerOf(id) : BROADCAST;
    case 'pty:list':
      return str(data?.forWindow) ? to(data.forWindow) : BROADCAST;
    case 'dor:controlRequest': {
      const workspace = str(data?.params?.workspace);
      const holder = workspace && windowOfWorkspace(workspace);
      if (holder) return to(holder);
      const named = str(data?.params?.window)?.match(/^window:(.+)$/)?.[1];
      if (named && registry.has(named)) return to(named);
      const surfaceId = str(data?.surfaceId);
      if (!surfaceId) return focusOrder.length ? to(focusOrder[0]) : BROADCAST;
      if (owners.has(surfaceId)) return to(owners.get(surfaceId));
      return { kind: 'unowned', requestId: str(data?.requestId) ?? '', surfaceId };
    }
    case 'dor:controlCancel': {
      const requestId = str(data?.requestId);
      return requestId && dorTargets.has(requestId) ? to(dorTargets.get(requestId)) : BROADCAST;
    }
    case 'burrow:ask': {
      const surfaceId = str(data?.params?.surfaceId);
      return surfaceId && owners.has(surfaceId) ? to(owners.get(surfaceId)) : BROADCAST;
    }
    case 'voice:result':
      return DROP;
    default:
      if (event.startsWith('alert:')) {
        if (str(data?.forWindow)) return to(data.forWindow);
        return id ? ownerOf(id) : BROADCAST;
      }
      return BROADCAST;
  }
}

/** Deliver one sidecar line where `route` sends it, then the bookkeeping Rust
 *  does after its emit. */
function deliver(event, data) {
  const where = route(event, data);
  if (where.kind === 'broadcast') {
    broadcast('sidecar', { event, data });
  } else if (where.kind === 'to') {
    sendTo(where.label, 'sidecar', { event, data });
  } else if (where.kind === 'unowned') {
    // Never a sibling window: acting on the wrong terminal is worse than failing.
    writeSidecar('dor:controlResponse', {
      requestId: where.requestId, ok: false, error: `No Dormouse window owns surface '${where.surfaceId}'`,
    });
  } else if (event === 'pty:data' && typeof data?.id === 'string' && typeof data.data === 'string' && data.data.length > 0) {
    // Output no window will parse is acknowledged on its behalf (`dropped_output_ack`).
    writeSidecar('pty:ack', { id: data.id, chars: data.data.length });
  }
  const delivered = where.kind === 'to' ? where.label : null;
  const requestId = str(data?.requestId);
  if (event === 'dor:controlRequest' && delivered && requestId) dorTargets.set(requestId, delivered);
  if (event === 'dor:controlCancel' && requestId) dorTargets.delete(requestId);
  if (event === 'burrow:ask' && delivered && str(data?.burrowRequestId)) {
    writeSidecar('burrow:askDelivered', { burrowRequestId: data.burrowRequestId, windows: [delivered] });
  }
}

function writeSidecar(event, data = {}) {
  sidecar?.stdin?.write(`${JSON.stringify({ event, data })}\n`);
}

function requestSidecar(event, data, responseEvent, pick, timeoutMs = 10000) {
  const requestId = `dev-${++requestSeq}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(requestId);
      reject(new Error(`${event} timed out`));
    }, timeoutMs);
    pending.set(requestId, {
      responseEvent,
      resolve: (payload) => {
        clearTimeout(timer);
        resolve(pick(payload));
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });
    writeSidecar(event, { ...data, requestId });
  });
}

// Every command takes `(args, window)`: the invoking page's label, which Rust
// reads off the invoking `tauri::Window`.
const fireAndForget = {
  pty_spawn: ({ id, options }, window) => {
    owners.set(id, window);
    writeSidecar('pty:spawn', { id, options });
  },
  // `userInput` rides the write, as `pty_write` in src-tauri/src/lib.rs carries it.
  pty_write: ({ id, data, userInput }) => writeSidecar('pty:input', {
    id, data, ...(userInput === true ? { userInput: true } : {}),
  }),
  pty_resize: ({ id, cols, rows }) => writeSidecar('pty:resize', { id, cols, rows }),
  pty_ack: ({ id, chars }) => writeSidecar('pty:ack', { id, chars }),
  pty_theme_colors: ({ colors }) => writeSidecar('pty:themeColors', colors),
  pty_kill: ({ id }) => {
    owners.delete(id);
    writeSidecar('pty:kill', { id });
  },
  // Lists and replays only what this window owns, named so the answer routes
  // back to it alone (`pty_request_init` in src-tauri/src/lib.rs).
  pty_request_init: ({ requestId } = {}, window) =>
    writeSidecar('pty:requestInit', { forWindow: window, ids: ownedBy(window), requestId }),
  dor_control_response: ({ response }) => {
    if (typeof response?.requestId === 'string') dorTargets.delete(response.requestId);
    writeSidecar('dor:controlResponse', response);
  },
  // What Rust learns from the window's own focus events.
  window_focused: (_args, window) => touchFocus(window),
  // The Burrow's whole bridge rides one passthrough, stamped with the invoking
  // window as Rust stamps it (`burrow_command` in src-tauri/src/lib.rs): an ask
  // settles on having heard from each window.
  burrow_command: ({ payload }, window) => writeSidecar('burrow:command', { ...payload, window }),
  // The app's one AlertManager lives in the sidecar; its answers come back over
  // the event stream like every other sidecar line. Stamped with the invoking
  // page's label, as Rust stamps the invoking window's
  // (`alert_command` in src-tauri/src/lib.rs).
  alert_command: ({ payload }, window) => writeSidecar('alert:command', { ...payload, window }),
  // Owned by the invoking window (`iframe_release_proxy` in src-tauri/src/lib.rs).
  iframe_release_proxy: ({ lease }, window) => writeSidecar('iframe:releaseProxy', { owner: window, id: lease ?? null }),
  kill_sidecar_now: () => shutdown(),
  // The page posts it through `send`, as Tauri's `pty_cancel_input` returns nothing.
  pty_cancel_input: ({ id, inputId }) => writeSidecar('pty:cancelInput', { id, inputId }),
};

const invokeMap = {
  browser_request: ({ request }) => requestSidecar('browser:request', { request }, 'browser:result', (data) => data.result, BROWSER_REQUEST_TIMEOUT_MS),
  get_available_shells: (_args) => requestSidecar('pty:getShells', {}, 'pty:shells', (data) => data.shells ?? []),
  pty_send_input: ({ id, events, inputId }) => requestSidecar('pty:sendInput', { id, events, inputId }, 'pty:inputDone', data => data, 24 * 60 * 60 * 1000),
  pty_get_cwds: ({ ids }) => requestSidecar('pty:getCwds', { ids }, 'pty:cwds', (data) => data.cwds ?? {}),
  pty_context: ({ request }) => requestSidecar('pty:context', request, 'pty:context', data => data),
  pty_get_open_ports_many: ({ ids }) => requestSidecar('pty:getOpenPortsMany', { ids }, 'pty:openPortsMany', (data) => data.ports ?? {}),
  read_clipboard_file_paths: () => requestSidecar('clipboard:readFiles', {}, 'clipboard:files', (data) => data.paths ?? null),
  read_clipboard_image_as_file_path: () => requestSidecar('clipboard:readImage', {}, 'clipboard:image', (data) => data.path ?? null),
  read_clipboard_text: () => requestSidecar('clipboard:readText', {}, 'clipboard:text', (data) => data.text ?? null),
  write_clipboard_text: ({ text }) => requestSidecar('clipboard:writeText', { text }, 'clipboard:written', () => null),
  // Invoked at boot, so the release lands before this page's first lease.
  iframe_release_proxy: async ({ lease }, window) => { writeSidecar('iframe:releaseProxy', { owner: window, id: lease ?? null }); return null; },
  iframe_create_proxy_url: ({ target, embedderOrigins, lease }, window) => requestSidecar('iframe:createProxyUrl', {
    target, embedderOrigins,
    ...(typeof lease === 'string' ? { lease: { owner: window, id: lease } } : {}),
  }, 'iframe:proxyUrl', (data) => data.result),
  // Managed voice, the passthrough `managed_voice` in src-tauri/src/lib.rs;
  // 20_000 mirrors its MANAGED_VOICE_TIMEOUT.
  managed_voice: ({ payload }) =>
    requestSidecar('voice:command', payload, 'voice:result', (data) => data.result, 20_000),
  tool_control: ({ request }) =>
    requestSidecar('tool:control', { request }, 'tool:result', (data) => data.result),
  // One ownership scan, the HTTP exchange, and IPC (TOOL_SAVE_BRIDGE_TIMEOUT_MS).
  tool_save: ({ request }, window) => {
    if (owners.get(request?.id) !== window) return { saved: false, error: 'This window no longer owns the Tool.' };
    return requestSidecar('tool:save', { request }, 'tool:saved', (data) => data.result, openPortRequestTimeoutMs(1) + 20_000);
  },
  git_info: ({ paths }) =>
    requestSidecar('git:info', { paths }, 'git:infoResult', (data) => data.result),
  agent_skills: ({ request }) =>
    requestSidecar('skills:request', { request }, 'skills:result', (data) => data.result),
  // Agent recovery (docs/specs/standalone.md -> "Agent recovery"). The harness
  // mirrors the persistence answer, so it claims exactly as Rust does, over the
  // identical sidecar half. There is no `capture_agent_recovery` here: capture
  // is a quit-only step and the harness has no quit.
  take_recovery_commands: ({ paneIds }) =>
    requestSidecar('recovery:take', { paneIds }, 'recovery:commands', (data) => data.commands ?? {}),
  // The Workspace registry (docs/specs/standalone.md -> "Workspace registry"):
  // one id counter per kind, shared by every window.
  workspace_reserve_ids: ({ count }) => reserve('workspace', count),
  // Surface ids (docs/specs/transport.md -> "Surface ids"): never at or below
  // the floor the page restored, which outlives this process in localStorage.
  surface_reserve_ids: ({ count, floor }) => reserve('surface', count, floor),
  boot_reserve_ids: async ({ workspaces, surfaces, floor }) =>
    ({ workspaces: await reserve('workspace', workspaces), surfaces: await reserve('surface', surfaces, floor) }),
  workspace_report: async ({ entries }, window) => {
    registry.set(window, (Array.isArray(entries) ? entries : [])
      .map((entry) => ({ id: String(entry?.id ?? ''), name: String(entry?.name ?? '') })));
    // Restored browser state survives this process; mirror Rust's report seed.
    const seeded = ids.workspace;
    for (const entry of entries ?? []) {
      const minted = workspaceIdNumber(String(entry?.id ?? ''));
      if (minted !== null) ids.workspace = Math.max(ids.workspace, minted + 1);
    }
    if (ids.workspace !== seeded) await saveIds().catch((error) => console.error(`[ids] ${error}`));
    return null;
  },
};

// The next Workspace and Surface numbers, persisted before any is handed out as
// Rust's `ids.json` is, so a restart never re-mints a killed Surface's number.
// Per worktree, the lifetime of the harness browser's localStorage, where the
// page keeps its session.
const idsFile = path.join(repoRoot, 'node_modules', '.cache', 'dormouse-innerdogfood', 'ids.json');
const ids = loadIds();
function loadIds() {
  mkdirSync(path.dirname(idsFile), { recursive: true });
  try {
    const { workspace, surface } = JSON.parse(readFileSync(idsFile, 'utf8'));
    if (Number.isSafeInteger(workspace) && Number.isSafeInteger(surface)) return { workspace: Math.max(2, workspace), surface: Math.max(1, surface) };
  } catch {
    // None yet, or unreadable: start over, as a fresh state root does.
  }
  return { workspace: 2, surface: 1 };
}
/** Writes queue behind one another, each taking the counters as they stand
 *  when it starts, so the file never moves back. */
let saving = Promise.resolve();
function saveIds() {
  const saved = saving.then(() => writeJsonAtomic(path.dirname(idsFile), idsFile, { ...ids }, { durable: true }));
  saving = saved.catch(() => {});
  return saved;
}
/** `count` ids of `kind` (clamped as the hosts clamp), each above `floor`,
 *  persisted before any is handed out: none when the write fails, as the
 *  hosts answer. */
async function reserve(kind, count, floor = 0) {
  const n = Math.max(1, Math.min(ID_RESERVE_MAX_BLOCK, Number(count) || 1));
  const first = Math.max(ids[kind], (Number(floor) || 0) + 1);
  ids[kind] = first + n;
  try {
    await saveIds();
  } catch (error) {
    console.error(`[ids] ${error}; handing out no ids`);
    return [];
  }
  const idFor = kind === 'surface' ? surfaceIdFor : workspaceIdFor;
  return Array.from({ length: n }, (_, i) => idFor(first + i));
}

async function readJson(req) {
  // The application/json requirement is enforced in the gate below, before
  // routing, so that it also covers a route that never reads a body.
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function cors(req, res) {
  for (const [name, value] of Object.entries(corsHeaders(viteOrigin, req.headers.origin))) {
    res.setHeader(name, value);
  }
}

// `DORMOUSE_BROWSER_DEV_TRACE=1`: log each page's commands under its window
// label, minus the per-keystroke and per-chunk ones.
const TRACE = process.env.DORMOUSE_BROWSER_DEV_TRACE === '1';
const UNTRACED = new Set(['pty_write', 'pty_ack', 'pty_resize', 'pty_theme_colors', 'pty_get_cwds', 'git_info']);
function trace(window, cmd, args) {
  if (!TRACE || UNTRACED.has(cmd)) return;
  log(`[${window}] ${cmd} ${JSON.stringify(args ?? {}).slice(0, 160)}`);
}

function startHostServer() {
  const server = http.createServer(async (req, res) => {
    if (!viteOrigin) {
      res.writeHead(404).end('not found');
      return;
    }
    cors(req, res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }
    // Before routing, before reading a body: an unauthorized caller must not be
    // able to tell this port apart from a closed one, so answer exactly what the
    // fall-through 404 answers.
    if (!isAuthorized(req, { token: bridgeToken, port: hostPort })) {
      res.writeHead(404).end('not found');
      return;
    }
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host}`);
      const window = windowOf(url);
      if (req.method === 'GET' && url.pathname === '/__dormouse_dev_host/events') {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
          // No access-control-allow-origin here: cors(req, res) already set it, and
          // writeHead merges what setHeader recorded.
        });
        if (!sseClients.has(window)) sseClients.set(window, new Set());
        sseClients.get(window).add(res);
        noteWindow(window);
        log(`page connected as window ${window}`);
        sendSse(res, 'sidecar', { event: 'dev:connected', data: { pid: process.pid, window } });
        req.on('close', () => sseClients.get(window)?.delete(res));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/__dormouse_dev_host/send') {
        const { cmd, args } = await readJson(req);
        const fn = fireAndForget[cmd];
        if (!fn) throw new Error(`unknown send command ${cmd}`);
        trace(window, cmd, args);
        fn(args || {}, window);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/__dormouse_dev_host/invoke') {
        const { cmd, args } = await readJson(req);
        const fn = invokeMap[cmd];
        if (!fn) throw new Error(`unknown invoke command ${cmd}`);
        trace(window, cmd, args);
        const result = await fn(args || {}, window);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result }));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/__dormouse_dev_host/console') {
        const { level, args } = await readJson(req);
        console.error(`[browser ${level || 'log'}] ${(args || []).join(' ')}`);
        res.writeHead(204).end();
        return;
      }
      res.writeHead(404).end('not found');
    } catch (err) {
      res.writeHead(500, { 'content-type': 'text/plain' }).end(err instanceof Error ? err.message : String(err));
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(hostPort, '127.0.0.1', () => {
      server.off('error', reject);
      hostPort = server.address().port;
      resolve(server);
    });
  });
}

function startSidecar() {
  sidecar = spawn(process.execPath, [sidecarScript], {
    cwd: sidecarDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      DORMOUSE_NODE: process.execPath,
      DORMOUSE_CLI_BIN: dorBinDir,
      DORMOUSE_CLI_JS: dorEntrypoint,
      DORMOUSE_CONTROL_TOKEN: controlToken,
      DORMOUSE_STATE_DIR: stateDir,
      // The harness mirrors the persistence answer, so a reload here claims from
      // the same agent-recovery record the app's quit writes — under this run's
      // own temp state, never the installed app's.
      DORMOUSE_RECOVERY_DIR: stateDir,
      // Reaches the inner host and, through it, every inner terminal's `dor`;
      // this harness's own browser keeps the caller's directory.
      [AGENT_BROWSER_SOCKET_DIR_ENV]: agentBrowserDir,
    },
  });
  log(`sidecar pid=${sidecar.pid}`);
  log(`burrow state dir: ${stateDir}`);
  log(`recovery state dir: ${stateDir}`);
  log(`inner agent-browser socket dir: ${agentBrowserDir}`);

  createInterface({ input: sidecar.stdout }).on('line', (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      console.error(`[sidecar stdout] ${line}`);
      return;
    }
    const event = msg.event;
    const data = msg.data ?? null;
    const requestId = data && typeof data.requestId === 'string' ? data.requestId : null;
    if (requestId) {
      const pendingRequest = pending.get(requestId);
      if (pendingRequest && pendingRequest.responseEvent === event) {
        pending.delete(requestId);
        if (typeof data.error === 'string') pendingRequest.reject(new Error(data.error));
        else pendingRequest.resolve(data);
        return;
      }
    }
    deliver(event, data);
  });
  createInterface({ input: sidecar.stderr }).on('line', (line) => console.error(`[sidecar] ${line}`));
  sidecar.on('error', (err) => {
    console.error(err);
    shutdown(1);
  });
  sidecar.on('exit', (code, signal) => {
    log(`sidecar exited code=${code} signal=${signal}`);
    for (const request of pending.values()) request.reject(new Error('sidecar exited'));
    pending.clear();
    shutdown(1);
  });
}

async function startVite() {
  // The bridge credential reaches the page only, never process.env: the
  // sidecar's PTYs must not inherit it.
  ({ vite, origin: viteOrigin } = await startDevVite({
    'import.meta.env.VITE_DORMOUSE_BROWSER_DEV_HOST': JSON.stringify(`http://127.0.0.1:${hostPort}/?t=${bridgeToken}`),
  }));
  log(`app URL: ${viteOrigin}`);
}

async function openAgentBrowser() {
  const binary = insideDormouse ? 'dor' : 'agent-browser';
  const identity = insideDormouse && !process.env.DORMOUSE_BROWSER_DEV_AB_SESSION
    ? ['--key', worktreeKey]
    : ['--session', browserSession];
  const args = insideDormouse ? ['agent-browser', ...identity] : identity;
  const command = `${binary} ${args.join(' ')}`;
  if (process.env.DORMOUSE_BROWSER_DEV_HEADED === '1') args.push('--headed');
  args.push('open', viteOrigin);
  browser = spawn(binary, args, { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] });
  createInterface({ input: browser.stdout }).on('line', (line) => console.error(`[${binary}] ${line}`));
  createInterface({ input: browser.stderr }).on('line', (line) => console.error(`[${binary}] ${line}`));
  await new Promise((resolve, reject) => {
    browser.once('error', reject);
    browser.once('exit', (code, signal) => code === 0
      ? resolve()
      : reject(new Error(`${binary} exited code=${code} signal=${signal}`)));
  });
  // Name what was actually passed. `dor agent-browser --key` is namespaced by the Workspace
  // that will hold the browser, which only the host can resolve
  // (docs/specs/dor-browser.md -> "Managed identity"), so printing a
  // `sessionForKey` guess here would name a bare-Wall session nothing created.
  log(`agent-browser ${identity[0] === '--key' ? 'key' : 'session'}: ${identity[1]}`);
  log(`try: ${command} snapshot -i`);
}

/**
 * The caller's id when this harness runs as a Dor Tool, else undefined. The
 * Tool frames the announced port in its own pane (docs/specs/dor-tool.md ->
 * Serving), so a keyed browser opened on top would split off a second copy of
 * the app. `--kind tool` leaves the caller in the list only when it is a Tool.
 */
async function callerToolId() {
  if (!insideDormouse || process.env.DORMOUSE_BROWSER_DEV_AB_SESSION) return undefined;
  const list = spawn('dor', ['list', '--kind', 'tool', '--json'], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'ignore'] });
  let stdout = '';
  list.stdout.on('data', (chunk) => { stdout += chunk; });
  const code = await new Promise((resolve) => {
    list.once('error', () => resolve(-1));
    list.once('close', resolve);
  });
  if (code !== 0) return undefined;
  try {
    return JSON.parse(stdout).caller_surface_id ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The inner app's agent-browser daemons, each with its browser. Once
 * their socket directory goes nothing can reach them again, so
 * they go with the run. Every `<session>.pid` there was written during this run,
 * by a daemon the inner app started. The whole tree is read before any signal,
 * since a browser whose daemon dies first is reparented out of reach.
 */
function stopInnerDaemons() {
  let pids;
  try {
    pids = readdirSync(agentBrowserDir).filter(name => name.endsWith('.pid'))
      .map(name => Number(readFileSync(path.join(agentBrowserDir, name), 'utf8').trim()))
      .filter(pid => Number.isSafeInteger(pid) && pid > 0);
  } catch {
    return;
  }
  for (const pid of pids) {
    const killer = treeKillCommand(pid, process.env, process.platform === 'win32');
    if (killer) {
      spawnSync(killer.binary, killer.args, { stdio: 'ignore', windowsHide: true });
      continue;
    }
    const tree = [pid];
    const listed = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).stdout ?? '';
    const parents = listed.trim().split('\n').map(line => line.trim().split(/\s+/).map(Number));
    for (let i = 0; i < tree.length; i++) {
      for (const [child, parent] of parents) if (parent === tree[i] && !tree.includes(child)) tree.push(child);
    }
    for (const member of tree) {
      try { process.kill(member, 'SIGTERM'); } catch { /* already gone */ }
    }
  }
}

// Both directories belong to this run alone, so they go with it. Removed only
// once the children are gone, since the sidecar writes its state there while
// it shuts down.
function removeRunDirs() {
  stopInnerDaemons();
  for (const dir of [stateDir, agentBrowserDir]) rmSync(dir, { recursive: true, force: true });
}

async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const clients of sseClients.values()) for (const client of clients) client.end();
  sseClients.clear();
  hostServer?.close();
  hostServer?.closeAllConnections();
  const children = new Set([browser, sidecar].filter(child =>
    child?.pid && child.exitCode === null && child.signalCode === null));
  const childrenClosed = [...children].map(child => new Promise(resolve => {
    child.once('exit', () => {
      children.delete(child);
      resolve();
    });
    child.kill('SIGTERM');
  }));
  // Bound cleanup even when a child or open request stops responding.
  const timeout = setTimeout(() => {
    for (const child of children) child.kill('SIGKILL');
    removeRunDirs();
    process.exit(code);
  }, 3000);
  await Promise.all([vite?.close(), ...childrenClosed]);
  clearTimeout(timeout);
  removeRunDirs();
  process.exit(code);
}

process.on('SIGINT', () => shutdown());
process.on('SIGTERM', () => shutdown());

try {
  hostServer = await startHostServer();
  log(`starting browser dev host on http://127.0.0.1:${hostPort}`);
  // Local stderr only; this credential dies with the process.
  log(`bridge token: ${bridgeToken}`);
  log(`try: curl -H 'content-type: application/json' -d '{"cmd":"pty_request_init"}' 'http://127.0.0.1:${hostPort}/__dormouse_dev_host/send?t=${bridgeToken}'`);
  await startVite();
  startSidecar();
  // Announce the actual bound port, including an OS-assigned one.
  const vitePort = Number(new URL(viteOrigin).port);
  tellHost(key => serveSequence({ port: vitePort }, key));
  const toolId = await callerToolId();
  if (toolId) log(`Tool ${toolId} shows the app; try: dor agent-browser --surface ${toolId} snapshot -i`);
  else await openAgentBrowser();
  log('running; Ctrl-C to stop');
} catch (err) {
  console.error(err);
  await shutdown(1);
}
