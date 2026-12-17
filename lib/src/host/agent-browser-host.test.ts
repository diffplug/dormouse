import { spawn } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, promises as fsp, statSync, utimesSync, writeFileSync } from 'fs';
import { createServer, type Server } from 'net';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { BrowserOp, BrowserRequestBinding } from '../lib/platform/browser-automation';
import { WebSocket, WebSocketServer } from 'ws';
import { neutralBrowserCwd } from './browser-neutral-cwd';
import { DAEMON_ACTION_TIMEOUT_MS, createAgentBrowserProvider } from './agent-browser-host';
import { createBrowserCaptures, type BrowserCaptures } from './browser-capture';
import { createBrowserHost } from './browser-host';
import { openViewer, syncStates } from './browser-host-test-utils';
import { SYNC_SETTLE_MS } from './browser-sync';
import { WINDOW_GONE_GRACE_MS } from './browser-viewer';

type SpawnResult = { stdout?: string; stderr?: string; code?: number };

const spawnMock = vi.hoisted(() => vi.fn());
/** The mode each spawn stated, keyed by the args `spawnMock` saw: the host
 *  follows every `--session <name>` with `--headed <mode>`, which the mock
 *  strips so the args read as the operation's own argv. */
const spawnHeaded = vi.hoisted(() => new WeakMap<string[], boolean>());

// A pid no process on this machine can hold (macOS/Linux pid_max is far lower),
// so `process.kill(pid, 0)` answers ESRCH: "the daemon exited".
const DEAD_PID = 2147483000;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const spawnResult = (result: SpawnResult) => ({
  ok: true as const,
  exitCode: result.code ?? 0,
  stdout: result.stdout ?? '',
  stderr: result.stderr ?? '',
});

/** Dispatch spawns by their subcommand (the args after `--session <name>`),
 *  for flows where `open` must stay pending while other commands answer. */
function mockSpawnByCommand(handlers: Record<string, (args: string[]) => Promise<SpawnResult> | SpawnResult>) {
  const calls: string[][] = [];
  spawnMock.mockImplementation(async (_binary: string, args: string[]) => {
    const rest = args[0] === '--session' ? args.slice(2) : args;
    // A headed `open` reads as `--headed open`, the one call tests key by mode.
    const headedOpen = rest[0] === 'open' && spawnHeaded.get(args) === true;
    calls.push(headedOpen ? [...args.slice(0, args.length - rest.length), '--headed', ...rest] : args);
    const key = headedOpen ? '--headed open' : rest[0];
    const handler = handlers[key];
    if (!handler) throw new Error(`unexpected spawn: ${args.join(' ')}`);
    return spawnResult(await handler(args));
  });
  return calls;
}

/** A listener standing in for the daemon's stream server, so a port named in
 *  `<session>.stream` actually accepts connections. */
async function listen(): Promise<{ port: number; server: Server }> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return { port: address.port, server };
}

function closeServer(server: Server): Promise<void> {
  return new Promise<void>((resolve) => server.close(() => resolve()));
}

/** A port nothing listens on: bind, read it, release it. */
async function closedPort(): Promise<number> {
  const { port, server } = await listen();
  await closeServer(server);
  return port;
}

/** Point the host at a fresh state directory for each test of the suite, and
 *  reset the spawn mock. */
function useTempSocketDir(prefix: string): void {
  const originalSocketDir = process.env.AGENT_BROWSER_SOCKET_DIR;
  beforeEach(() => {
    spawnMock.mockReset();
    process.env.AGENT_BROWSER_SOCKET_DIR = mkdtempSync(join(tmpdir(), prefix));
  });
  afterEach(() => {
    if (originalSocketDir === undefined) delete process.env.AGENT_BROWSER_SOCKET_DIR;
    else process.env.AGENT_BROWSER_SOCKET_DIR = originalSocketDir;
  });
}

function writeState(session: string, ext: 'pid' | 'stream' | 'port', value: number): void {
  writeFileSync(join(process.env.AGENT_BROWSER_SOCKET_DIR!, `${session}.${ext}`), `${value}\n`);
}

/** A browser's CDP endpoint on loopback whose pages are `pages` (URL by
 *  target id), beside a service worker, which is none: the targets it was
 *  asked to close, and what `get cdp-url` prints for it. */
async function fakeCdp(pages: Record<string, string>) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  onTestFinished(() => {
    for (const client of server.clients) client.terminate();
    server.close();
  });
  await new Promise((resolve) => server.once('listening', resolve));
  const closed: string[] = [];
  server.on('connection', (ws) => ws.on('message', (data) => {
    const message = JSON.parse(data.toString()) as { id: number; method: string; params?: { targetId?: string } };
    const answer = (result: unknown) => ws.send(JSON.stringify({ id: message.id, result }));
    if (message.method === 'Target.getTargets') {
      answer({ targetInfos: [
        ...Object.entries(pages).map(([targetId, url]) => ({ targetId, type: 'page', url })),
        { targetId: 'sw', type: 'service_worker', url: 'https://example.com/sw.js' },
      ] });
    } else if (message.method === 'Target.closeTarget') {
      closed.push(message.params!.targetId!);
      answer({ success: true });
    } else answer({});
  }));
  const url = `ws://127.0.0.1:${(server.address() as { port: number }).port}/devtools/browser/fake`;
  return { closed, printed: { stdout: `${url}\n` } };
}

// A port something accepts on, standing in for a daemon's stream server.
let acceptingPort = 0;
let acceptingServer: Server | undefined;
beforeAll(async () => { ({ port: acceptingPort, server: acceptingServer } = await listen()); });
afterAll(async () => { if (acceptingServer) await closeServer(acceptingServer); });

/** Give each session a daemon its state files prove live: a pid file naming
 *  this test process, beside a stream port that accepts (the host drives no
 *  other). A test that dials the stream writes its own port afterwards. */
function running(...sessions: string[]): void {
  for (const session of sessions) {
    writeState(session, 'pid', process.pid);
    writeState(session, 'stream', acceptingPort);
  }
}

// The host spawns through dor-lib-common's spawnAndCapture; mock just that
// boundary (not its internal cross-spawn — spawnAndCapture's own behavior is
// covered by dor-lib-common's tests), keeping the package's other real exports.
vi.mock('dor-lib-common', async (importOriginal) => ({
  ...(await importOriginal<typeof import('dor-lib-common')>()),
  spawnAndCapture: (binary: string, args: string[], ...rest: unknown[]) => {
    if (args[2] !== '--headed' || !['true', 'false'].includes(args[3]!)) throw new Error(`no mode stated: ${args.join(' ')}`);
    const argv = [...args.slice(0, 2), ...args.slice(4)];
    spawnHeaded.set(argv, args[3] === 'true');
    return spawnMock(binary, argv, ...rest);
  },
  resolveBinaryPath: (binary: string) => binary === 'agent-browser' ? '/test/bin/agent-browser' : binary,
}));

type Host = ReturnType<typeof createBrowserHost>;

/** The shared browser host, driving agent-browser only. */
function makeHost(provider = createAgentBrowserProvider()): Host {
  // Give each host its own launch environment as both shipping hosts do.
  // A queued screencast stop can outlive the test that set the socket directory.
  const env = { ...process.env };
  return createBrowserHost({ writeClipboardText: vi.fn(), launchEnv: async () => env, providers: { 'agent-browser': () => provider } });
}

/** One agent-browser request through `host`, bound to `binding`. */
function ab(host: Host, op: BrowserOp, binding: BrowserRequestBinding = {}) {
  return host.request({ provider: 'agent-browser', binding, ...op });
}

function enqueueSpawnResults(results: SpawnResult[]) {
  const queue = [...results];
  spawnMock.mockImplementation((binary: string, args: string[]) => {
    const result = queue.shift();
    if (!result) throw new Error(`unexpected spawn: ${binary} ${args.join(' ')}`);
    return Promise.resolve({
      ok: true as const,
      exitCode: result.code ?? 0,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
    });
  });
}

describe('agent-browser host relaunch', () => {
  useTempSocketDir('dormouse-ab-host-test-');

  it('closes the blank and new-tab pages a launch leaves beside its page, over the browser\'s CDP', async () => {
    // `tab list` names neither the `chrome://newtab/` page nor any page but
    // agent-browser's own. No pid file here (an older CLI): the port comes
    // from `stream status` once `open` has returned, and the sweep runs after.
    const cdp = await fakeCdp({ blank: 'about:blank', newtab: 'chrome://newtab/', real: 'https://example.com/' });
    enqueueSpawnResults([
      {}, // close
      {}, // --headed open
      { stdout: JSON.stringify({ port: 61218 }) },
      cdp.printed, // get cdp-url, to list the pages
      cdp.printed, // … to close one
      cdp.printed, // … and the other
    ]);

    const host = makeHost();
    const result = await ab(host, { op: 'launch', url: 'https://example.com/', headed: true }, { session: 'dormouse_1_default', binaryPath: '/usr/local/bin/agent-browser' });

    expect(result).toEqual({
      ok: true, stream: 61218, headed: true, session: 'dormouse_1_default', nativeIdentity: 'dormouse_1_default', binaryPath: '/usr/local/bin/agent-browser',
    });
    // Last first.
    await vi.waitFor(() => expect(cdp.closed).toEqual(['newtab', 'blank']));
  });

  it('pop-out returns the relaunched daemon\'s port while `open` is still waiting on the page', async () => {
    // The killed daemon leaves its state files behind: a dead pid and a port
    // nothing listens on. The relaunch must not read those as the new daemon.
    const session = 'dormouse_1_default';
    const stale = await closedPort();
    writeState(session, 'pid', DEAD_PID);
    writeState(session, 'stream', stale);
    const opened = deferred<SpawnResult>();
    const cdp = await fakeCdp({ blank: 'about:blank', real: 'https://example.com/' });
    const calls = mockSpawnByCommand({
      close: () => ({}),
      '--headed open': () => opened.promise,
      get: () => cdp.printed,
    });
    const host = makeHost();
    const popOut = ab(host, { op: 'launch', url: 'https://example.com/', headed: true }, { session: session });

    // While the stale files are all there is, the launch waits.
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(calls.some((args) => args.includes('cdp-url'))).toBe(false);
    // The new daemon comes up: a fresh pid and a port that accepts connections.
    const { port, server } = await listen();
    try {
      writeState(session, 'pid', DEAD_PID + 1);
      writeState(session, 'stream', port);
      expect(await popOut).toEqual({ ok: true, stream: port, headed: true, session, nativeIdentity: session });
      // `open` has not returned, so no daemon command (the blank-tab sweep) has
      // been queued behind it.
      expect(calls.some((args) => args.includes('cdp-url'))).toBe(false);
      expect(calls.some((args) => args.includes('stream'))).toBe(false);

      opened.resolve({ code: 1, stderr: 'Operation timed out. The page may still be loading' });
      await vi.waitFor(() => expect(cdp.closed).toEqual(['blank']));
    } finally {
      await closeServer(server);
    }
  });

  it('does not run an earlier relaunch\'s blank-tab sweep after a later relaunch begins', async () => {
    const session = 'dormouse_1_default';
    const firstOpened = deferred<SpawnResult>();
    const secondClose = deferred<SpawnResult>();
    let closeCount = 0;
    const calls = mockSpawnByCommand({
      close: () => (++closeCount === 1 ? {} : secondClose.promise),
      '--headed open': () => firstOpened.promise,
    });
    // Seed the daemon state that pop-out replaces. Wait until headed open has
    // started before publishing the successor, so a slow CI runner cannot make
    // the host mistake the successor PID for the one it replaced.
    const stale = await closedPort();
    writeState(session, 'pid', DEAD_PID);
    writeState(session, 'stream', stale);
    const host = makeHost();
    const popOut = ab(host, { op: 'launch', url: 'https://example.com/', headed: true }, { session: session });
    await vi.waitFor(() => expect(calls.some((args) => args.includes('--headed'))).toBe(true));
    const { port, server } = await listen();
    try {
      writeState(session, 'pid', DEAD_PID + 1);
      writeState(session, 'stream', port);
      expect(await popOut).toEqual({ ok: true, stream: port, headed: true, session, nativeIdentity: session });

      // The second relaunch invalidates the first one's post-open tail before
      // its close queues behind that still-pending `open` command.
      void ab(host, { op: 'launch', url: 'https://example.com/', headed: false }, { session: session });
      await vi.waitFor(() => expect(closeCount).toBe(2));
      firstOpened.resolve({ code: 1, stderr: 'Operation timed out' });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(calls.some((args) => args.includes('cdp-url'))).toBe(false);
    } finally {
      await closeServer(server);
    }
  });

  it('does not run a relaunch blank-tab sweep after the session is explicitly closed', async () => {
    const session = 'dormouse_1_default';
    const opened = deferred<SpawnResult>();
    const explicitClose = deferred<SpawnResult>();
    let closeCount = 0;
    const calls = mockSpawnByCommand({
      close: () => (++closeCount === 1 ? {} : explicitClose.promise),
      '--headed open': () => opened.promise,
    });
    const stale = await closedPort();
    writeState(session, 'pid', DEAD_PID);
    writeState(session, 'stream', stale);
    const host = makeHost();
    const popOut = ab(host, { op: 'launch', url: 'https://example.com/', headed: true }, { session: session });
    await vi.waitFor(() => expect(calls.some((args) => args.includes('--headed'))).toBe(true));
    const { port, server } = await listen();
    try {
      writeState(session, 'pid', DEAD_PID + 1);
      writeState(session, 'stream', port);
      expect(await popOut).toEqual({ ok: true, stream: port, headed: true, session, nativeIdentity: session });

      // Pane kill/render-swap enters command('close') and invalidates the
      // relaunch tail synchronously, before the close queues behind open.
      void ab(host, { op: 'close' }, { session: session });
      await vi.waitFor(() => expect(closeCount).toBe(2));
      opened.resolve({ code: 1, stderr: 'Operation timed out' });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(calls.some((args) => args.includes('cdp-url'))).toBe(false);
    } finally {
      await closeServer(server);
    }
  });

  it('does not run a relaunch blank-tab sweep during host shutdown', async () => {
    const session = 'dormouse_1_default';
    const opened = deferred<SpawnResult>();
    let closeCount = 0;
    const calls = mockSpawnByCommand({
      close: () => {
        closeCount += 1;
        // The shutdown close releases the still-pending headed open. Its
        // continuation must already be invalidated before this can happen.
        if (closeCount === 2) opened.resolve({ code: 1, stderr: 'Operation timed out' });
        return {};
      },
      '--headed open': () => opened.promise,
    });
    const stale = await closedPort();
    writeState(session, 'pid', DEAD_PID);
    writeState(session, 'stream', stale);
    const host = makeHost();
    const popOut = ab(host, { op: 'launch', url: 'https://example.com/', headed: true }, { session: session });
    await vi.waitFor(() => expect(calls.some((args) => args.includes('--headed'))).toBe(true));
    const { port, server } = await listen();
    try {
      writeState(session, 'pid', DEAD_PID + 1);
      writeState(session, 'stream', port);
      expect(await popOut).toEqual({ ok: true, stream: port, headed: true, session, nativeIdentity: session });

      await host.close();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(closeCount).toBe(2);
      expect(calls.some((args) => args.includes('cdp-url'))).toBe(false);
    } finally {
      await closeServer(server);
    }
  });

  it('open() treats a timed-out page load as a live launch, and a launch with no daemon as a failure', async () => {
    const host = makeHost();
    let session = '';
    // Timed out, daemon up (pid file present): the browser is on the page.
    mockSpawnByCommand({
      open: (args) => {
        session = args[1];
        writeState(session, 'pid', DEAD_PID);
        return { code: 1, stderr: 'Operation timed out. The page may still be loading' };
      },
      stream: () => ({ stdout: JSON.stringify({ port: 61219 }) }),
    });
    expect(await ab(host, { op: 'launch', url: 'https://slow.example/', headed: false })).toEqual({
      ok: true, session: expect.stringMatching(/^dormouse_1_gui-/), nativeIdentity: session, stream: 61219, headed: false,
    });

    // Failed with no daemon at all: fail, and close so nothing half-launched
    // outlives the swap.
    const calls = mockSpawnByCommand({
      open: () => ({ code: 1, stderr: 'boom' }),
      close: () => ({}),
    });
    expect(await ab(host, { op: 'launch', url: 'https://slow.example/', headed: false })).toEqual({ ok: false, error: 'boom' });
    expect(calls.some((args) => args[2] === 'close')).toBe(true);
    expect(calls.some((args) => args[2] === 'stream')).toBe(false);
  });

  it('states the mode it launched a session in on every call, so a configured headed cannot flip it', async () => {
    const provider = createAgentBrowserProvider();
    const b = { session: 'dormouse_1_mode' };
    spawnMock.mockImplementation(async () => spawnResult({}));
    await provider.open(b, 'https://example.com/', true);
    await provider.close(b, 1000);
    // A closed session's next launcher picks its mode; `dor` launches headless.
    await provider.open(b, 'https://example.com/', false);
    await provider.close(b, 1000);
    expect(spawnMock.mock.calls.map(([, args]) => `${spawnHeaded.get(args)} ${(args as string[]).slice(2).join(' ')}`)).toEqual([
      'true open https://example.com/', 'true close', 'false open https://example.com/', 'false close',
    ]);
  });

  it('reports a zero-exit launch that publishes no stream port without claiming it exited unsuccessfully', async () => {
    const host = makeHost();
    mockSpawnByCommand({
      open: () => ({}),
      stream: () => ({ stdout: '{}' }),
      close: () => ({}),
    });
    expect(await ab(host, { op: 'launch', url: 'https://example.com/', headed: false })).toEqual({
      ok: false,
      error: 'agent-browser published no stream port',
    });

    mockSpawnByCommand({
      close: () => ({}),
      '--headed open': () => ({}),
      stream: () => ({ stdout: '{}' }),
    });
    expect(await ab(host, { op: 'launch', url: 'https://example.com/', headed: true }, { session: 'dormouse_1_default' })).toEqual({
      ok: false,
      error: 'agent-browser published no stream port',
    });
  });
});

describe('agent-browser host daemon stop', () => {
  useTempSocketDir('dormouse-ab-host-stop-');
  const session = 'dormouse_1_tool-t';
  const page = 'http://localhost:6006/';

  it('navigates a live headless daemon a named launch reopens, stopping nothing', async () => {
    const { port, server } = await listen();
    writeState(session, 'pid', process.pid);
    writeState(session, 'stream', port);
    const calls = mockSpawnByCommand({ open: () => ({}) });
    const realKill = process.kill.bind(process);
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => (signal === 0 ? realKill(pid, 0) : true));
    try {
      // A Tool re-announced: the same session, headless, another page.
      expect(await ab(makeHost(), { op: 'launch', url: page, headed: false }, { session })).toMatchObject({ ok: true, stream: port, headed: false });
      await vi.waitFor(() => expect(calls).toEqual([['--session', session, 'open', page]]));
      expect(kill.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([]);
    } finally {
      kill.mockRestore();
      await closeServer(server);
    }
  });

  it.each([
    ['names a live process from before this boot', true, true],
    ['names a live process with no stream that accepts', false, false],
  ])('never signals a pid file that %s', async (_name, streaming, preBoot) => {
    const { port, server } = await listen();
    writeState(session, 'pid', process.pid);
    writeState(session, 'stream', streaming ? port : await closedPort());
    if (preBoot) {
      for (const ext of ['pid', 'stream']) utimesSync(join(process.env.AGENT_BROWSER_SOCKET_DIR!, `${session}.${ext}`), 0, 0);
    }
    const calls = mockSpawnByCommand({ close: () => ({}), '--headed open': () => ({}), stream: () => ({ stdout: JSON.stringify({ port }) }), tab: () => ({ stdout: JSON.stringify({ tabs: [] }) }) });
    // The pid named is this test's own: record a signal rather than send it.
    const realKill = process.kill.bind(process);
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => (signal === 0 ? realKill(pid, 0) : true));
    try {
      // A pop-out: the other mode, so a relaunch that stops what runs first.
      const host = makeHost();
      await ab(host, { op: 'launch', url: page, headed: true }, { session });
      // `close` starts no daemon; only the signal needs proof.
      expect(calls.filter((args) => args.includes('close'))).toEqual([['--session', session, 'close']]);
      expect(kill.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([]);
      await host.close();
    } finally {
      kill.mockRestore();
      await closeServer(server);
    }
  });

  it('bounds the CLI a close runs, which a hung daemon would otherwise hold forever', async () => {
    enqueueSpawnResults([{}]);
    await ab(makeHost(), { op: 'close' }, { session });
    expect(spawnMock).toHaveBeenCalledExactlyOnceWith('/test/bin/agent-browser', ['--session', session, 'close'], { cwd: neutralBrowserCwd(), env: expect.any(Object), timeoutMs: 10_000 });
  });

  it('terminates a daemon its state files prove live before relaunching it in the other mode', async () => {
    const { port, server } = await listen();
    const daemon = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    await new Promise((resolve) => daemon.once('spawn', resolve));
    const exited = new Promise((resolve) => daemon.once('exit', resolve));
    writeState(session, 'pid', daemon.pid!);
    writeState(session, 'stream', port);
    mockSpawnByCommand({ close: () => ({}), '--headed open': () => ({}), stream: () => ({ stdout: JSON.stringify({ port }) }), tab: () => ({ stdout: JSON.stringify({ tabs: [] }) }) });
    const kill = vi.spyOn(process, 'kill');
    try {
      const host = makeHost();
      await ab(host, { op: 'launch', url: page, headed: true }, { session });
      expect(kill).toHaveBeenCalledWith(daemon.pid, 'SIGTERM');
      await exited;
      // The port read that ends the launch is bounded by the launch's deadline.
      const status = spawnMock.mock.calls.find(([, args]) => (args as string[]).includes('stream'))!;
      expect(status[2]).toEqual({ cwd: neutralBrowserCwd(), env: expect.any(Object), timeoutMs: expect.any(Number) });
      expect(status[2].timeoutMs).toBeGreaterThan(0);
      expect(status[2].timeoutMs).toBeLessThanOrEqual(40_000);
      await host.close();
    } finally {
      kill.mockRestore();
      daemon.kill('SIGKILL');
      await closeServer(server);
    }
  });
});

describe('agent-browser host launch directory', () => {
  useTempSocketDir('dormouse-ab-cwd-test-');

  // agent-browser reads `./agent-browser.json` from its working directory, so
  // a GUI launch or relaunch must run where the `dor agent-browser` that made the pane ran.
  it('opens in the binding\'s project directory, and in the neutral one once that is gone', async () => {
    const project = mkdtempSync(join(tmpdir(), 'dormouse-ab-project-'));
    const host = makeHost();
    const openCalls = () => spawnMock.mock.calls.filter(([, args]) => (args as string[]).includes('open'));
    mockSpawnByCommand({ open: () => ({ code: 1, stderr: 'boom' }), close: () => ({}) });
    await ab(host, { op: 'launch', url: 'http://localhost:5173/', headed: false }, { cwd: project });
    expect(openCalls()[0][2]).toEqual({ cwd: project, env: expect.any(Object) });

    await fsp.rm(project, { recursive: true });
    spawnMock.mockClear();
    await ab(host, { op: 'launch', url: 'http://localhost:5173/', headed: false }, { cwd: project });
    expect(openCalls()[0][2]).toEqual({ cwd: neutralBrowserCwd(), env: expect.any(Object) });
  });

  it('runs in the neutral directory, never the host\'s own, when no binding names a project', async () => {
    const host = makeHost();
    mockSpawnByCommand({ open: () => ({ code: 1, stderr: 'boom' }), close: () => ({}) });
    await ab(host, { op: 'launch', url: 'http://localhost:5173/', headed: false });
    expect(spawnMock.mock.calls.length).toBeGreaterThan(0);
    for (const [, , options] of spawnMock.mock.calls) expect((options as { cwd?: string }).cwd).toBe(neutralBrowserCwd());
  });

  it('runs a verb other than open in the neutral directory even for a binding with a project', async () => {
    const project = mkdtempSync(join(tmpdir(), 'dormouse-ab-project-'));
    enqueueSpawnResults([{}]);
    await ab(makeHost(), { op: 'close' }, { session: 'dormouse_1_neutral', cwd: project });
    expect(spawnMock.mock.calls[0][2]).toMatchObject({ cwd: neutralBrowserCwd() });
  });
});

describe('agent-browser host attach', () => {
  const session = 'dormouse_1_default';
  useTempSocketDir('dormouse-ab-attach-test-');

  it('reads a live daemon\'s port from its state files and spawns nothing', async () => {
    const { port, server } = await listen();
    try {
      // This test process stands in for the live daemon.
      writeState(session, 'pid', process.pid);
      writeState(session, 'stream', port);
      const host = makeHost();
      expect(await ab(host, { op: 'attach', url: 'https://example.com/' }, { session })).toEqual({ ok: true, stream: port, session, nativeIdentity: session });
      expect(spawnMock).not.toHaveBeenCalled();
    } finally {
      await closeServer(server);
    }
  });

  it('never relaunches a daemon that is up but not streaming, nor a gone one it has no page for', async () => {
    const host = makeHost();
    writeState(session, 'pid', process.pid);
    writeState(session, 'stream', await closedPort());
    expect((await ab(host, { op: 'attach', url: 'https://example.com/' }, { session })).ok).toBe(false);

    writeState(session, 'pid', DEAD_PID);
    expect((await ab(host, { op: 'attach' }, { session })).ok).toBe(false);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  // Any verb starts a daemon to answer when none runs, at about:blank: an
  // operation on a daemon gone while its pane was hidden, or on one in a
  // socket directory the host does not share, must start nothing.
  // The proof is the one a stop needs before it signals a pid.
  it('runs no operation on a session whose state files do not prove its daemon live', async () => {
    const host = makeHost();
    const ops: BrowserOp[] = [
      { op: 'navigate', url: 'https://example.com/' },
      { op: 'history', dir: 'back' },
      { op: 'tab', action: 'select', tabId: 't1' },
      { op: 'viewport', width: 800, height: 600, dpr: 2 },
      { op: 'edit', edit: 'copy' },
    ];
    const provider = createAgentBrowserProvider();
    const cases: [string, () => Promise<void>][] = [
      ['no state files', async () => {}],
      ['a dead pid', async () => writeState(session, 'pid', DEAD_PID)],
      ['a live pid with no stream that accepts', async () => {
        writeState(session, 'pid', process.pid);
        writeState(session, 'stream', await closedPort());
      }],
      ...['65536', '123garbage', '1.5', '-1'].map((value): [string, () => Promise<void>] => [
        `an invalid stream port ${value}`, async () => {
          running(session);
          writeFileSync(join(process.env.AGENT_BROWSER_SOCKET_DIR!, `${session}.stream`), value);
        },
      ]),
      ['a live pid and stream from before this boot', async () => {
        running(session);
        for (const ext of ['pid', 'stream']) utimesSync(join(process.env.AGENT_BROWSER_SOCKET_DIR!, `${session}.${ext}`), 0, 0);
      }],
    ];
    for (const [name, arrange] of cases) {
      await arrange();
      for (const op of ops) {
        expect(await ab(host, op, { session }), `${name}: ${JSON.stringify(op)}`).toEqual({ ok: false, error: `agent-browser session '${session}' is not running` });
      }
      // Nor a capture for a viewer socket.
      await expect(provider.screenshot({ session }, async () => '/nonexistent/shot.jpg'), name).rejects.toThrow('is not running');
    }
    expect(spawnMock).not.toHaveBeenCalled();
    // Proven live, the same operation runs.
    running(session);
    enqueueSpawnResults([{}]);
    expect(await ab(host, ops[1], { session })).toEqual({ ok: true });
  });

  it('relaunches a gone daemon at the page named, headed for a pop-out, and tracks that window for shutdown', async () => {
    writeState(session, 'pid', DEAD_PID);
    writeState(session, 'stream', await closedPort());
    const { port, server } = await listen();
    const opened = deferred<SpawnResult>();
    const cdp = await fakeCdp({ real: 'https://example.com/' });
    const calls = mockSpawnByCommand({
      '--headed open': () => {
        // This test process stands in for the relaunched daemon.
        writeState(session, 'pid', process.pid);
        writeState(session, 'stream', port);
        return opened.promise;
      },
      get: () => cdp.printed,
      close: () => ({}),
    });
    try {
      const host = makeHost();
      // Two panes restoring one session relaunch it once.
      const [first, second] = await Promise.all([
        ab(host, { op: 'attach', url: 'https://example.com/', headed: true }, { session }),
        ab(host, { op: 'attach', url: 'https://example.com/', headed: true }, { session }),
      ]);
      // Opened at the page, so the caller has no navigation left to run; the
      // second found the browser the first brought up, at the first's page.
      expect(first).toEqual({ ok: true, stream: port, relaunched: true, session, nativeIdentity: session });
      expect(second).toEqual({ ok: true, stream: port, session, nativeIdentity: session });
      expect(calls).toEqual([
        ['--session', session, 'close'],
        ['--session', session, '--headed', 'open', 'https://example.com/'],
      ]);
      // Once `open` returns, the sweep finds no stray blank tab to close.
      opened.resolve({});
      await vi.waitFor(() => expect(calls).toContainEqual(['--session', session, 'get', 'cdp-url']));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(cdp.closed).toEqual([]);
      expect(calls.filter((args) => args.includes('close'))).toEqual([['--session', session, 'close']]);

      await host.close();
      expect(calls).toContainEqual(['--session', session, 'close']);
    } finally {
      await closeServer(server);
    }
  });

  it('relaunches a caller-named session at the page, and refuses a malformed one', async () => {
    const host = makeHost();
    const { port, server } = await listen();
    const calls = mockSpawnByCommand({
      close: () => ({}),
      open: () => {
        writeState('dormouse_1_tool-a', 'pid', DEAD_PID);
        writeState('dormouse_1_tool-a', 'stream', port);
        return {};
      },
      stream: () => ({ stdout: JSON.stringify({ port }) }),
      tab: () => ({ stdout: JSON.stringify({ tabs: [] }) }),
    });
    try {
      const binding = { session: 'dormouse_1_tool-a' };
      expect(await ab(host, { op: 'launch', url: 'http://localhost:5173/', headed: false }, binding)).toEqual({
        ok: true, session: 'dormouse_1_tool-a', nativeIdentity: 'dormouse_1_tool-a', stream: port, headed: false,
      });
      // Whatever held the session is closed first, so the launch lands headless.
      expect(calls[0]).toEqual(['--session', 'dormouse_1_tool-a', 'close']);
      expect(calls).toContainEqual(['--session', 'dormouse_1_tool-a', 'open', 'http://localhost:5173/']);
      const spawned = calls.length;
      expect(await ab(host, { op: 'launch', url: 'http://localhost:5173/', headed: false }, { session: '../evil' })).toEqual({ ok: false, error: 'a valid session name is required' });
      expect(calls).toHaveLength(spawned);
    } finally {
      await closeServer(server);
    }
  });
});

describe('agent-browser host viewer', () => {
  const session = 'dormouse_1_default';
  useTempSocketDir('dormouse-ab-view-test-');
  const hosts: Host[] = [];
  const servers: WebSocketServer[] = [];
  afterEach(async () => {
    await Promise.all(hosts.splice(0).map((host) => host.close()));
    for (const server of servers.splice(0)) {
      for (const client of server.clients) client.terminate();
      server.close();
    }
  });

  /** A loopback WebSocket server standing in for the daemon's stream, or for
   *  its browser's CDP endpoint. */
  async function fakeServer(onMessage: (message: Record<string, unknown>, client: WebSocket) => void = () => {}) {
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    servers.push(server);
    await new Promise((resolve) => server.once('listening', resolve));
    const received: Record<string, unknown>[] = [];
    let client: WebSocket | undefined;
    server.on('connection', (ws) => {
      client = ws;
      ws.on('message', (data) => {
        const message = JSON.parse(data.toString());
        received.push(message);
        onMessage(message, ws);
      });
    });
    return {
      port: (server.address() as { port: number }).port,
      received,
      connected: () => vi.waitFor(() => expect(client).toBeDefined()).then(() => client!),
      send: (message: unknown) => client!.send(typeof message === 'string' ? message : JSON.stringify(message)),
      /** The stream clients still open. */
      clients: () => [...server.clients].filter((ws) => ws.readyState === WebSocket.OPEN),
      /** `message` to every open stream client, as the daemon sends it. */
      broadcast: (message: unknown) => {
        for (const ws of server.clients) if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
      },
    };
  }

  /** The host's viewer socket onto a daemon streaming on `port`. */
  async function view(port: number, headed = false) {
    const host = makeHost();
    hosts.push(host);
    const { url } = await ab(host, { op: 'view', stream: port, ...(headed ? { headed } : {}) }, { session });
    return openViewer(url!);
  }

  // A frame's base64 body, large enough to be told from a control message by size.
  const frame = (fill: number, deviceWidth = 800) => ({ type: 'frame', data: Buffer.alloc(13_000, fill).toString('base64'), metadata: { deviceWidth, deviceHeight: 600 } });

  /** A frame body with a baseline JPEG's start and frame header. */
  const jpeg = (fill: number, width = 800, height = 600) => {
    const bytes = Buffer.alloc(13_000, fill);
    bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff], 0);
    return bytes.toString('base64');
  };

  it('relays the daemon stream, dropping its unchanged re-broadcasts and decoding each changed frame once', async () => {
    running(session);
    const daemon = await fakeServer();
    writeState(session, 'stream', daemon.port);
    spawnMock.mockImplementation(async (_binary: string, args: string[]) => {
      if (args.includes('screenshot')) writeFileSync(args[3], Uint8Array.from([0xff, 0xd8, 0x99]));
      return spawnResult({});
    });
    const viewer = await view(daemon.port);
    await daemon.connected();
    const tabs = { type: 'tabs', tabs: [{ tabId: 't1', url: 'https://example.com/', title: 'Example', active: true }] };
    daemon.send({ type: 'status', connected: true, screencasting: true, viewportWidth: 800, viewportHeight: 600 });
    daemon.send(tabs);
    daemon.send(tabs);
    // Input opens the window in which every changed frame paints at once. The
    // host's clock holds still until they land, so a slow runner never closes it.
    const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now());
    onTestFinished(() => clock.mockRestore());
    viewer.send({ type: 'input_mouse', eventType: 'mouseMoved', x: 1, y: 1 });
    await vi.waitFor(() => expect(daemon.received).toHaveLength(1));
    daemon.send(frame(1));
    daemon.send(frame(1));
    daemon.send(frame(2, 900));
    // A frame small enough to pass for a control message is deduplicated too.
    const small = { type: 'frame', data: Buffer.alloc(100, 3).toString('base64'), metadata: { deviceWidth: 900, deviceHeight: 600 } };
    daemon.send(small);
    daemon.send(small);
    // A viewport narrower than Chrome's narrowest window is shown in one.
    daemon.send(frame(4, 390));
    // A commit edge is never deduplicated: a reload commits the same URL.
    daemon.send({ type: 'url', url: 'https://example.com/' });
    daemon.send({ type: 'url', url: 'https://example.com/' });
    await vi.waitFor(() => expect(viewer.states).toHaveLength(4));
    clock.mockRestore();
    expect(viewer.states).toEqual([
      { type: 'status', connected: true, screencasting: true, viewportWidth: 800, viewportHeight: 600 },
      { ...tabs, tabs: [{ ...tabs.tabs[0] }] },
      { type: 'url', url: 'https://example.com/' },
      { type: 'url', url: 'https://example.com/' },
    ]);
    await vi.waitFor(() => expect(viewer.frames.filter((f) => f.kind === 'crisp').length).toBeGreaterThan(0));
    const provisional = viewer.frames.filter((f) => f.kind === 'provisional');
    expect(provisional.map((f) => [f.jpeg[0], f.jpeg.byteLength, f.size?.width, f.windowWidth])).toEqual([[1, 13_000, 800, 800], [2, 13_000, 900, 900], [3, 100, 900, 900], [4, 13_000, 390, 500]]);
    expect([...viewer.frames.find((f) => f.kind === 'crisp')!.jpeg]).toEqual([0xff, 0xd8, 0x99]);
  });

  it('drops a frame that differs from the last only in its timestamp, so a capture never pulses another', async () => {
    running(session);
    const daemon = await fakeServer();
    writeState(session, 'stream', daemon.port);
    let captures = 0;
    let width = 800;
    // Each `screenshot` makes the daemon broadcast the page again, with a new timestamp.
    spawnMock.mockImplementation(async (_binary: string, args: string[]) => {
      if (args.includes('screenshot')) {
        captures += 1;
        writeFileSync(args[3], Uint8Array.from([0xff, 0xd8, 0x99]));
        daemon.send(stamped(1, width, 100 + captures));
      }
      return spawnResult({});
    });
    const stamped = (fill: number, deviceWidth: number, timestamp: number) => ({ ...frame(fill, deviceWidth), metadata: { deviceWidth, deviceHeight: 600, timestamp } });
    await view(daemon.port);
    await daemon.connected();
    daemon.send({ type: 'status', connected: true, screencasting: true, viewportWidth: 800, viewportHeight: 600 });
    daemon.send(stamped(1, 800, 1));
    await vi.waitFor(() => expect(captures).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(captures).toBe(1);
    // The same image at a new size still goes on, and pulses one capture.
    width = 900;
    daemon.send(stamped(1, 900, 200));
    await vi.waitFor(() => expect(captures).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(captures).toBe(2);
  });

  it("paints the frame a daemon screenshot sends at the last trusted size, and a capped frame at its status viewport", async () => {
    running(session);
    const daemon = await fakeServer();
    writeState(session, 'stream', daemon.port);
    const viewer = await view(daemon.port);
    await daemon.connected();
    viewer.send({ type: 'input_mouse', eventType: 'mouseMoved', x: 1, y: 1 });
    await vi.waitFor(() => expect(daemon.received).toHaveLength(1));
    daemon.send({ type: 'status', connected: true, screencasting: true, viewportWidth: 800, viewportHeight: 600 });
    daemon.send({ type: 'frame', data: jpeg(1), metadata: { deviceWidth: 800, deviceHeight: 600 } });
    // agent-browser 0.45.0 names a DPR-2 viewport in device pixels on the frame a `screenshot` emits.
    daemon.send({ type: 'frame', data: jpeg(2), metadata: { deviceWidth: 1600, deviceHeight: 1200 } });
    // A frame capped by `AGENT_BROWSER_STREAM_MAX_WIDTH` names the viewport its status reports.
    daemon.send({ type: 'status', connected: true, screencasting: true, viewportWidth: 1600, viewportHeight: 1200 });
    daemon.send({ type: 'frame', data: jpeg(3), metadata: { deviceWidth: 1600, deviceHeight: 1200 } });
    await vi.waitFor(() => expect(viewer.frames.filter((f) => f.kind === 'provisional')).toHaveLength(3));
    expect(viewer.frames.filter((f) => f.kind === 'provisional').map((f) => [f.jpeg[11], f.size, f.windowWidth])).toEqual([
      [1, { width: 800, height: 600 }, 800],
      [2, { width: 800, height: 600 }, 800],
      [3, { width: 1600, height: 1200 }, 1600],
    ]);
  });

  it('follows a change to a viewport narrower than Chrome\'s window, whose frames name the window or never come', async () => {
    running(session);
    const daemon = await fakeServer();
    writeState(session, 'stream', daemon.port);
    let shot = 0;
    spawnMock.mockImplementation(async (_binary: string, args: string[]) => {
      if (args.includes('screenshot')) writeFileSync(args[3], Uint8Array.from([0xff, 0xd8, ++shot]));
      return spawnResult({});
    });
    const viewer = await view(daemon.port);
    await daemon.connected();
    const status = (viewportWidth: number, viewportHeight: number) => daemon.send({ type: 'status', connected: true, screencasting: true, viewportWidth, viewportHeight });
    const shown = () => viewer.frames.at(-1);
    // As agent-browser 0.45.0 sent them (Chrome 150).
    status(768, 1024);
    daemon.send({ type: 'frame', data: jpeg(1, 768, 1024), metadata: { deviceWidth: 768, deviceHeight: 1024 } });
    await vi.waitFor(() => expect(shown()).toMatchObject({ kind: 'crisp', size: { width: 768, height: 1024 } }));
    viewer.send({ type: 'sync', width: 390, height: 844, dpr: 1, engagement: 'e1' });
    await vi.waitFor(() => expect(spawnMock.mock.calls.map(([, args]) => args.slice(2).join(' '))).toContain('set viewport 390 844 1'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    // No frame follows: the page is captured at its new size all the same.
    status(390, 844);
    await vi.waitFor(() => expect(shown()).toMatchObject({ kind: 'crisp', size: { width: 390, height: 844 } }));
    daemon.send({ type: 'frame', data: jpeg(2, 390, 658), metadata: { deviceWidth: 500, deviceHeight: 844 } });
    await vi.waitFor(() => expect(syncStates(viewer).at(-1)).toBe('synced'));
  });

  it.each(['status', 'frame'])('keeps sync through narrow sizes, one frame each and its %s first', async (first) => {
    running(session);
    const daemon = await fakeServer();
    writeState(session, 'stream', daemon.port);
    spawnMock.mockImplementation(async () => spawnResult({}));
    const viewer = await view(daemon.port);
    await daemon.connected();
    for (const [width, height] of [[380, 800], [370, 800], [360, 790]]) {
      viewer.send({ type: 'sync', width, height, dpr: 1, engagement: 'e1' });
      await vi.waitFor(() => expect(spawnMock.mock.calls.map(([, args]) => args.slice(2).join(' '))).toContain(`set viewport ${width} ${height} 1`));
      await new Promise((resolve) => setTimeout(resolve, 20));
      const status = { type: 'status', connected: true, screencasting: true, viewportWidth: width, viewportHeight: height };
      const named = { type: 'frame', data: jpeg(1, width, Math.round(width * height / 500)), metadata: { deviceWidth: 500, deviceHeight: height } };
      for (const message of first === 'status' ? [status, named] : [named, status]) daemon.send(message);
      await new Promise((resolve) => setTimeout(resolve, SYNC_SETTLE_MS + 100));
      expect(syncStates(viewer).at(-1)).toBe('synced');
    }
  });

  it('ignores a stream message that is the JSON text null', async () => {
    // `null` parses; reading its `type` would throw inside the socket handler,
    // which is an uncaught exception in the host process.
    running(session);
    const daemon = await fakeServer();
    writeState(session, 'stream', daemon.port);
    const errors: unknown[] = [];
    const onUncaught = (error: unknown) => { errors.push(error); };
    process.on('uncaughtException', onUncaught);
    try {
      const viewer = await view(daemon.port);
      await daemon.connected();
      daemon.send('null');
      daemon.send({ type: 'url', url: 'https://example.com/' });
      await vi.waitFor(() => expect(viewer.states).toEqual([{ type: 'url', url: 'https://example.com/' }]));
      expect(errors).toEqual([]);
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  });

  it.each([false, true])('routes a tab list or URL too large to tell from a frame by size as state (headed: %s)', async (headed) => {
    running(session);
    const daemon = await fakeServer();
    writeState(session, 'stream', daemon.port);
    const viewer = await view(daemon.port, headed);
    await daemon.connected();
    const tabs = Array.from({ length: 80 }, (_, i) => ({
      tabId: `t${i}`,
      title: `Tab number ${i} — ${'x'.repeat(40)}`,
      url: `https://example.com/very/long/path/segment/${i}?q=${'y'.repeat(120)}`,
      active: i === 0,
    }));
    const url = `https://example.com/?q=${'x'.repeat(20_000)}`;
    for (const message of [{ type: 'tabs', tabs }, { type: 'url', url, timestamp: 1 }]) {
      expect(JSON.stringify(message).length).toBeGreaterThan(16_384);
      daemon.send(message);
    }
    await vi.waitFor(() => expect(viewer.states).toHaveLength(2));
    expect(viewer.states).toEqual([{ type: 'tabs', tabs }, { type: 'url', url }]);
    expect(viewer.frames).toEqual([]);
  });

  it('judges sync-to-pane by the daemon\'s changed frames, never its status', async () => {
    running(session);
    const daemon = await fakeServer();
    writeState(session, 'stream', daemon.port);
    spawnMock.mockImplementation(async () => spawnResult({}));
    const viewer = await view(daemon.port);
    await daemon.connected();
    viewer.send({ type: 'sync', width: 900, height: 600, dpr: 2, engagement: 'e1' });
    await vi.waitFor(() => expect(spawnMock.mock.calls.map(([, args]) => args.slice(2).join(' '))).toContain('set viewport 900 600 2'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    daemon.send(frame(1, 900));
    await vi.waitFor(() => expect(syncStates(viewer).at(-1)).toBe('synced'));
    // The daemon's status names a viewport too: never judged.
    daemon.send({ type: 'status', connected: true, screencasting: true, viewportWidth: 1280, viewportHeight: 720 });
    await new Promise((resolve) => setTimeout(resolve, SYNC_SETTLE_MS + 100));
    expect(syncStates(viewer).at(-1)).toBe('synced');
    // An agent's `set viewport`, as the daemon's frames show it.
    daemon.send(frame(2, 1024));
    await vi.waitFor(() => expect(syncStates(viewer).at(-1)).toBe('off'));
  });

  it('sizes the tab the daemon shows anew at the Fixed viewport, keyed on its stable tab id', async () => {
    running(session);
    const daemon = await fakeServer();
    writeState(session, 'stream', daemon.port);
    spawnMock.mockImplementation(async () => spawnResult({}));
    const host = makeHost();
    hosts.push(host);
    expect((await ab(host, { op: 'viewport', width: 900, height: 600, dpr: 2 }, { session })).ok).toBe(true);
    const { url } = await ab(host, { op: 'view', stream: daemon.port }, { session });
    const viewer = await openViewer(url!);
    await daemon.connected();
    const sized = () => spawnMock.mock.calls.filter(([, args]) => args.slice(2).join(' ') === 'set viewport 900 600 2').length;
    const tabs = (...list: [string, boolean, string][]) => daemon.send({ type: 'tabs', tabs: list.map(([tabId, active, title]) => ({ tabId, url: `https://example.com/${tabId}`, title, active })) });
    tabs(['t1', true, 'One']);
    tabs(['t1', true, 'Renamed']);
    await vi.waitFor(() => expect(viewer.states).toHaveLength(2));
    expect(sized()).toBe(1);
    // A popup the daemon reports active comes up at its own size.
    tabs(['t1', false, 'Renamed'], ['t2', true, 'Popup']);
    await vi.waitFor(() => expect(sized()).toBe(2));
  });

  describe('rebinding the screencast to the active tab', () => {
    const tabsOf = (...list: [string, boolean][]) => ({ type: 'tabs', tabs: list.map(([tabId, active]) => ({ tabId, url: `https://example.com/${tabId}`, title: tabId, active })) });

    /** The daemon's own socket, answering each action with `answer`. */
    async function daemonSocket(answer: (action: string) => object | null = (action) => (action === 'screencast_stop' ? { success: false, error: 'No screencast active' } : { success: true }), name = session) {
      const actions: string[] = [];
      const server = createServer((client) => {
        let buffered = '';
        client.on('data', (data) => {
          buffered += data.toString();
          const end = buffered.indexOf('\n');
          if (end < 0) return;
          const request = JSON.parse(buffered.slice(0, end)) as { id: string; action: string };
          actions.push(request.action);
          const reply = answer(request.action);
          if (reply) client.end(`${JSON.stringify({ id: request.id, ...reply })}\n`);
        });
        client.on('error', () => {});
      });
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        if (process.platform === 'win32') server.listen(0, '127.0.0.1', resolve);
        else server.listen(join(process.env.AGENT_BROWSER_SOCKET_DIR!, `${name}.sock`), resolve);
      });
      const address = server.address();
      if (address && typeof address !== 'string') writeState(name, 'port', address.port);
      onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
      return { actions };
    }

    /** A daemon streaming for the session, and one host whose viewers watch it. */
    async function streaming(answer?: Parameters<typeof daemonSocket>[0]) {
      running(session);
      const daemon = await fakeServer();
      writeState(session, 'stream', daemon.port);
      const { actions } = await daemonSocket(answer);
      const host = makeHost();
      hosts.push(host);
      const viewer = async (headed = false) => {
        const { url } = await ab(host, { op: 'view', stream: daemon.port, ...(headed ? { headed } : {}) }, { session });
        return openViewer(url!);
      };
      return { daemon, host, viewer, actions };
    }
    const settled = () => new Promise((resolve) => setTimeout(resolve, 150));
    const RESTART = ['screencast_stop', 'screencast_start'];

    it('renews a parked CLI handover without a viewer, then closes the daemon at shutdown', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      onTestFinished(() => { vi.useRealTimers(); });
      const { host, viewer, actions } = await streaming();
      const pane = await viewer();
      await vi.waitFor(() => expect(actions).toEqual(RESTART));
      pane.socket.close();
      await vi.waitFor(() => expect(actions.at(-1)).toBe('screencast_stop'));
      vi.advanceTimersByTime(20 * 60_000);
      await vi.waitFor(() => expect(actions.at(-1)).toBe('stream_status'));
      await host.close();
      expect(actions).toEqual([...RESTART, 'screencast_stop', 'stream_status', 'close']);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('stops renewing a parked session once its daemon has ended some other way', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      onTestFinished(() => { vi.useRealTimers(); });
      const log = vi.fn();
      const provider = createAgentBrowserProvider({ log });
      running(session);
      await provider.retain!({ session }, acceptingPort);
      expect(vi.getTimerCount()).toBe(1);
      // `dor agent-browser close` or a crash: the stream stops accepting.
      writeState(session, 'stream', await closedPort());
      vi.advanceTimersByTime(20 * 60_000);
      await vi.waitFor(() => expect(log).toHaveBeenCalledWith(`[agent-browser] renewing ${session}: not the live daemon of this stream`));
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0));
    });

    it('closes an attached managed browser without a viewer, leaving a raw session alone', async () => {
      running(session, 'external');
      const { actions } = await daemonSocket();
      const borrowed = await daemonSocket(undefined, 'external');
      const host = makeHost();
      for (const name of [session, 'external']) {
        expect(await ab(host, { op: 'attach' }, { session: name })).toMatchObject({ ok: true });
      }
      await host.close();
      expect(actions).toEqual(['close']);
      expect(borrowed.actions).toEqual([]);
      expect(spawnMock).not.toHaveBeenCalled();
    });

    it.each(['launch', 'attach', 'reattach', 'view'] as const)('closes a managed daemon once when %s lands during shutdown', async (op) => {
      const { actions } = await daemonSocket();
      const provider = createAgentBrowserProvider();
      const host = makeHost(provider);
      const started = deferred<void>();
      const resume = deferred<void>();
      const ready = async () => {
        started.resolve();
        await resume.promise;
        return { stream: acceptingPort };
      };
      if (op === 'launch') {
        // The launch's stop and open are the only CLI calls.
        enqueueSpawnResults([{}, {}]);
        provider.probe = ready;
      } else if (op === 'attach' || op === 'reattach') {
        if (op === 'reattach') {
          running(session);
          expect(await ab(host, { op: 'attach' }, { session })).toMatchObject({ ok: true });
        }
        provider.find = ready;
      } else {
        provider.view = async () => {
          await ready();
          return { capturable: true, input: () => true, close: vi.fn() };
        };
      }
      let pending: ReturnType<typeof ab> | undefined;
      if (op === 'view') {
        const { url } = await ab(host, { op, stream: acceptingPort }, { session });
        await openViewer(url!);
      } else {
        pending = ab(host, op === 'launch' ? { op, headed: false } : { op: 'attach' }, { session });
      }
      await started.promise;
      const closing = host.close();
      if (op !== 'reattach') running(session);
      resume.resolve();
      await closing;
      expect(actions).toEqual(['close']);
      expect(spawnMock).toHaveBeenCalledTimes(op === 'launch' ? 2 : 0);
      await pending;
    });

    it('does not close the replacement when a session name moves to another daemon', async () => {
      running(session);
      const { actions } = await daemonSocket();
      const host = makeHost();
      expect(await ab(host, { op: 'attach' }, { session })).toMatchObject({ ok: true });
      writeState(session, 'stream', (await fakeServer()).port);
      await host.close();
      expect(actions).toEqual([]);
      expect(spawnMock).not.toHaveBeenCalled();
    });

    it('keeps a user timeout and forgets the daemon on explicit close', async () => {
      vi.stubEnv('AGENT_BROWSER_IDLE_TIMEOUT_MS', '1200000');
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      onTestFinished(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
      running(session);
      const { actions } = await daemonSocket();
      const host = makeHost();
      await ab(host, { op: 'attach' }, { session });
      vi.advanceTimersByTime(60 * 60_000);
      enqueueSpawnResults([{}]);
      expect(await ab(host, { op: 'close' }, { session })).toMatchObject({ ok: true });
      await host.close();
      expect(actions).toEqual([]);
      expect(spawnMock).toHaveBeenCalledTimes(1);
    });

    it('restarts the screencast when a viewer connects, and at once when the daemon makes another tab active', async () => {
      const { daemon, viewer, actions } = await streaming();
      await viewer();
      await daemon.connected();
      await vi.waitFor(() => expect(actions).toEqual(RESTART));
      daemon.send(tabsOf(['t1', true]));
      await settled();
      expect(actions).toEqual(RESTART);
      daemon.send(tabsOf(['t1', false], ['t2', true]));
      await vi.waitFor(() => expect(actions).toEqual([...RESTART, ...RESTART]));
      // Only a restart: no tab is ever selected.
      expect(spawnMock.mock.calls.map(([, args]) => args[2])).not.toContain('tab');
    });

    it('restarts once for a browser two viewers watch, and stops the screencast with the last', async () => {
      const { daemon, viewer, actions } = await streaming();
      const first = await viewer();
      const second = await viewer();
      await vi.waitFor(() => expect(daemon.clients()).toHaveLength(2));
      daemon.broadcast(tabsOf(['t1', true]));
      daemon.broadcast(tabsOf(['t1', false], ['t2', true]));
      await vi.waitFor(() => expect(actions).toEqual([...RESTART, ...RESTART]));
      await settled();
      expect(actions).toEqual([...RESTART, ...RESTART]);
      first.socket.close();
      await settled();
      expect(actions).toHaveLength(4);
      second.socket.close();
      await vi.waitFor(() => expect(actions).toEqual([...RESTART, ...RESTART, 'screencast_stop']));
    });

    it('restarts for a viewer that comes back after the daemon changed tabs unwatched', async () => {
      const { daemon, viewer, actions } = await streaming();
      const first = await viewer();
      await daemon.connected();
      daemon.send(tabsOf(['t1', true]));
      await vi.waitFor(() => expect(first.states).toHaveLength(1));
      first.socket.close();
      await vi.waitFor(() => expect(actions).toEqual([...RESTART, 'screencast_stop']));
      await viewer();
      await vi.waitFor(() => expect(actions).toEqual([...RESTART, 'screencast_stop', ...RESTART]));
    });

    it('sends nothing for a headed window', async () => {
      const { daemon, viewer, actions } = await streaming();
      await viewer(true);
      await daemon.connected();
      daemon.send(tabsOf(['t1', true]));
      daemon.send(tabsOf(['t1', false], ['t2', true]));
      await settled();
      expect(actions).toEqual([]);
    });

    it('takes any refusal as leaving the stream as it was, and keeps streaming', async () => {
      const { daemon, host, viewer, actions } = await streaming(() => ({ success: false, error: 'Not yet implemented: screencast_start' }));
      const pane = await viewer();
      await daemon.connected();
      await vi.waitFor(() => expect(actions).toEqual(RESTART));
      daemon.send(tabsOf(['t1', true]));
      await vi.waitFor(() => expect(pane.states).toHaveLength(1));
      const { diagnostics } = await ab(host, { op: 'diagnostics' } as BrowserOp, { session });
      expect(diagnostics?.screencast).toMatchObject({ refusals: 1, last: { outcome: expect.stringContaining('Not yet implemented') } });
    });

    it('bounds the whole answer in bytes, including the chunk with the newline', async () => {
      const { host, viewer } = await streaming(() => ({ success: true, detail: 'é'.repeat(32_768) }));
      await viewer();
      await vi.waitFor(async () => {
        const { diagnostics } = await ab(host, { op: 'diagnostics' } as BrowserOp, { session });
        expect(diagnostics?.screencast).toMatchObject({ refusals: 1, last: { outcome: 'refused: answer too long' } });
      });
    });

    it('takes a daemon that never answers as a refusal, in time', async () => {
      const { daemon, host, viewer, actions } = await streaming(() => null);
      await viewer();
      await daemon.connected();
      await vi.waitFor(() => expect(actions).toEqual(RESTART), { timeout: 2 * DAEMON_ACTION_TIMEOUT_MS + 1000 });
      await vi.waitFor(async () => expect((await ab(host, { op: 'diagnostics' } as BrowserOp, { session })).diagnostics?.screencast).toMatchObject({ refusals: 1 }), { timeout: DAEMON_ACTION_TIMEOUT_MS + 1000 });
    }, 10_000);

    it.runIf(process.platform === 'win32').each(['missing', 'malformed', 'out of range', 'before boot'])('refuses a Windows daemon port that is %s', async (condition) => {
      const { host, viewer, actions } = await streaming();
      const file = join(process.env.AGENT_BROWSER_SOCKET_DIR!, `${session}.port`);
      if (condition === 'missing') await fsp.unlink(file);
      else if (condition === 'before boot') utimesSync(file, new Date(0), new Date(0));
      else writeFileSync(file, condition === 'malformed' ? '123garbage' : '65536');
      await viewer();
      await vi.waitFor(async () => expect((await ab(host, { op: 'diagnostics' } as BrowserOp, { session })).diagnostics?.screencast).toMatchObject({ refusals: 1, last: { outcome: 'refused: no valid daemon port' } }));
      expect(actions).toEqual([]);
    });

    it('reaches no socket for a daemon its state files do not prove', async () => {
      const daemon = await fakeServer();
      const { actions } = await daemonSocket();
      // No pid file: the stream is watched, never driven.
      writeState(session, 'stream', daemon.port);
      const host = makeHost();
      hosts.push(host);
      const { url } = await ab(host, { op: 'view', stream: daemon.port }, { session });
      await openViewer(url!);
      await daemon.connected();
      daemon.send(tabsOf(['t1', true]));
      daemon.send(tabsOf(['t1', false], ['t2', true]));
      await settled();
      expect(actions).toEqual([]);
    });
  });

  it('sends the daemon only validated input, a paste as a key pair per character', async () => {
    running(session);
    const daemon = await fakeServer();
    writeState(session, 'stream', daemon.port);
    const viewer = await view(daemon.port);
    await daemon.connected();
    viewer.send({ type: 'input_keyboard', eventType: 'keyDown', key: 'a', code: 'KeyA', text: 'a', windowsVirtualKeyCode: 65, modifiers: 0, commands: ['selectAll'] });
    viewer.send({ type: 'input_text', text: 'x\n' });
    viewer.send({ type: 'navigate', url: 'file:///etc/passwd' });
    await vi.waitFor(() => expect(daemon.received).toHaveLength(5));
    expect(daemon.received).toEqual([
      { type: 'input_keyboard', eventType: 'keyDown', key: 'a', code: 'KeyA', text: 'a', windowsVirtualKeyCode: 65, modifiers: 0 },
      { type: 'input_keyboard', eventType: 'keyDown', key: 'x', code: '', text: 'x', windowsVirtualKeyCode: 0, modifiers: 0 },
      { type: 'input_keyboard', eventType: 'keyUp', key: 'x', code: '', text: '', windowsVirtualKeyCode: 0, modifiers: 0 },
      { type: 'input_keyboard', eventType: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13, modifiers: 0 },
      { type: 'input_keyboard', eventType: 'keyUp', key: 'Enter', code: 'Enter', text: '', windowsVirtualKeyCode: 13, modifiers: 0 },
    ]);
  });

  it('tells the viewer when the daemon goes away, and ends a viewer of a port nothing streams on', async () => {
    running(session);
    const daemon = await fakeServer();
    writeState(session, 'stream', daemon.port);
    const viewer = await view(daemon.port);
    (await daemon.connected()).terminate();
    expect(await viewer.closed).toBe(1000);
    expect(viewer.states).toEqual([{ type: 'status', connected: false, screencasting: false }]);

    const nowhere = await view(await closedPort());
    expect(await nowhere.closed).toBe(1011);
    expect(nowhere.states).toEqual([]);
    // Nor anything but a TCP port.
    const offRange = await view(70_000);
    expect(await offRange.closed).toBe(1011);
  });

  // `dor agent-browser` hands over the port it read under its own environment; under
  // the caller's own AGENT_BROWSER_SOCKET_DIR the host's state files know
  // nothing of it, or name another daemon of the same session.
  it.each([
    ['in a socket directory it does not share', false],
    ['beside a daemon of the same session name in its own', true],
  ])('watches a daemon it cannot prove live %s: every changed frame, and no capture', async (_name, sameName) => {
    if (sameName) running(session);
    const daemon = await fakeServer();
    const viewer = await view(daemon.port);
    await daemon.connected();
    for (let fill = 1; fill <= 3; fill++) daemon.send(frame(fill));
    await vi.waitFor(() => expect(viewer.frames).toHaveLength(3));
    expect(viewer.frames.map((f) => `${f.kind} ${f.jpeg[0]}`)).toEqual(['provisional 1', 'provisional 2', 'provisional 3']);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(spawnMock).not.toHaveBeenCalled();
  });

  /** How one page of a fake browser answers the host's measure. */
  type FakePage = { visibilityState: 'visible' | 'hidden'; innerWidth: number; innerHeight: number; devicePixelRatio: number };
  const shownPage = (innerWidth = 1200): FakePage => ({ visibilityState: 'visible', innerWidth, innerHeight: 736, devicePixelRatio: 2 });

  /** A browser's CDP endpoint whose window shows `pages` (target ids), each
   *  running the host's measure against `pageState(id)` — hidden unless
   *  given; a DevTools window and a service worker beside them, which are
   *  not the window's. */
  async function fakeBrowser(pages: string[], pageState: (id: string) => FakePage | undefined = () => undefined) {
    return fakeServer((message, client) => {
      const params = message.params as { targetId?: string; expression?: string } | undefined;
      const answer = (result: unknown) => client.send(JSON.stringify({ id: message.id, result }));
      if (message.method === 'Target.getTargets') {
        answer({ targetInfos: [
          ...pages.map((id) => ({ targetId: id, type: 'page', url: `https://${id}.example/`, title: id })),
          { targetId: 'tools', type: 'page', url: 'devtools://devtools/bundled/devtools_app.html', title: 'DevTools' },
          { targetId: 'sw', type: 'service_worker', url: 'https://one.example/sw.js' },
        ] });
      } else if (message.method === 'Target.attachToTarget') answer({ sessionId: `session-${params?.targetId}` });
      else if (message.method === 'Runtime.evaluate') {
        // The host's own expression, as the page would run it.
        const { visibilityState, ...globals } = pageState((message.sessionId as string).replace('session-', '')) ?? { ...shownPage(), visibilityState: 'hidden' };
        const run = new Function('document', ...Object.keys(globals), `return (${params!.expression});`);
        answer({ result: { value: run({ visibilityState }, ...Object.values(globals)) } });
      } else answer({});
    });
  }

  /** A headed viewer on a daemon whose browser's CDP is `cdp`. */
  async function headedView(cdp: Awaited<ReturnType<typeof fakeServer>>) {
    running(session);
    const daemon = await fakeServer();
    writeState(session, 'stream', daemon.port);
    enqueueSpawnResults([{ stdout: `ws://127.0.0.1:${cdp.port}/devtools/browser/abc\n` }]);
    const viewer = await view(daemon.port, true);
    await daemon.connected();
    await cdp.connected();
    return { viewer, daemon };
  }

  const cdpVerbs = () => spawnMock.mock.calls.map((call) => [(call[1] as string[]).slice(2), call[2]]);

  it('reports a headed window\'s pages as its tabs over its browser\'s CDP, in the daemon\'s order, the one shown active, and sends it no frames', async () => {
    const cdp = await fakeBrowser(['one', 'two'], (id) => (id === 'two' ? shownPage() : undefined));
    const { viewer, daemon } = await headedView(cdp);
    await vi.waitFor(() => expect(cdp.received.map((m) => m.method).slice(0, 2)).toEqual(['Target.setDiscoverTargets', 'Target.getTargets']));
    // The daemon lists what it tracks in strip order, by its own ids, and
    // refreshes it only when a CLI command completes.
    daemon.send({ type: 'tabs', tabs: [
      { targetId: 'unnamed', url: 'https://dropped.example/' },
      { tabId: 't1', targetId: 'two', url: 'https://stale.example/', title: 'Stale', active: false },
      { tabId: 't2', targetId: 'one', url: 'https://one.example/', title: 'one', active: true },
    ] });
    const lastTabs = () => viewer.states.filter((state) => state.type === 'tabs').at(-1);
    await vi.waitFor(() => expect(lastTabs()).toEqual({ type: 'tabs', tabs: [
      { tabId: 't1', url: 'https://two.example/', title: 'two', active: true },
      { tabId: 't2', url: 'https://one.example/', title: 'one', active: false },
    ] }));
    // A navigation in the window, and a tab the user opened there.
    cdp.send({ method: 'Target.targetInfoChanged', params: { targetInfo: { targetId: 'one', type: 'page', url: 'https://moved.example/', title: 'Moved' } } });
    cdp.send({ method: 'Target.targetCreated', params: { targetInfo: { targetId: 'three', type: 'page', url: 'https://three.example/', title: 'Three' } } });
    daemon.send(frame(1));
    await vi.waitFor(() => expect(lastTabs()).toEqual({ type: 'tabs', tabs: [
      { tabId: 't1', url: 'https://two.example/', title: 'two', active: true },
      { tabId: 't2', url: 'https://moved.example/', title: 'Moved', active: false },
      { tabId: 'three', url: 'https://three.example/', title: 'Three', active: false },
    ] }));
    expect(viewer.frames).toEqual([]);
    // Bounded like every call a viewer makes.
    expect(cdpVerbs()).toEqual([[['get', 'cdp-url'], { cwd: neutralBrowserCwd(), env: expect.any(Object), timeoutMs: 10_000 }]]);
  });

  it('reports a headed window gone once its browser has no page but DevTools, asking the browser nothing', async () => {
    const cdp = await fakeBrowser(['one', 'two']);
    const { viewer, daemon } = await headedView(cdp);
    daemon.send({ type: 'status', connected: true, screencasting: false });
    await vi.waitFor(() => expect(viewer.states.map((state) => state.type)).toContain('status'));
    // The user closes the window: its browser runs on, and its stream says nothing.
    cdp.send({ method: 'Target.targetDestroyed', params: { targetId: 'one' } });
    cdp.send({ method: 'Target.targetDestroyed', params: { targetId: 'two' } });
    expect(await viewer.closed).toBe(1000);
    expect(viewer.states.at(-1)).toEqual({ type: 'status', connected: false, screencasting: false });
    // Any CLI verb would open a blank window in it.
    expect(cdpVerbs()).toEqual([[['get', 'cdp-url'], { cwd: neutralBrowserCwd(), env: expect.any(Object), timeoutMs: 10_000 }]]);
  });

  it('never reads a tab closed and replaced as the window closing', async () => {
    const cdp = await fakeBrowser(['one']);
    const { viewer } = await headedView(cdp);
    await vi.waitFor(() => expect(viewer.states).toHaveLength(1));
    cdp.send({ method: 'Target.targetDestroyed', params: { targetId: 'one' } });
    cdp.send({ method: 'Target.targetCreated', params: { targetInfo: { targetId: 'two', type: 'page', url: 'chrome://newtab/', title: 'New Tab' } } });
    await new Promise((resolve) => setTimeout(resolve, 2 * WINDOW_GONE_GRACE_MS));
    expect(viewer.socket.readyState).toBe(WebSocket.OPEN);
  });

  it('reports gone a window that closed before its observer came', async () => {
    const { viewer } = await headedView(await fakeBrowser([]));
    expect(await viewer.closed).toBe(1000);
  });

  it('carries a headed window\'s own viewport and ratio in its status, measured on the page it shows', async () => {
    let shown = shownPage(1200);
    const cdp = await fakeBrowser(['background', 'shown', 'popup'], (id) => (id === 'shown' ? shown : id === 'popup' ? shownPage(400) : undefined));
    const { viewer, daemon } = await headedView(cdp);
    // The daemon's configured viewport, which the window does not follow.
    daemon.send({ type: 'status', connected: true, screencasting: false, viewportWidth: 1280, viewportHeight: 720 });
    await vi.waitFor(() => expect(viewer.states.filter((state) => state.type === 'status')).toContainEqual(
      { type: 'status', connected: true, screencasting: false, viewportWidth: 1200, viewportHeight: 736, devicePixelRatio: 2 },
    ));
    // The user resizes the window.
    shown = shownPage(900);
    await vi.waitFor(() => expect(viewer.states.at(-1)).toEqual(
      { type: 'status', connected: true, screencasting: false, viewportWidth: 900, viewportHeight: 736, devicePixelRatio: 2 },
    ), { timeout: 3000 });
    // Measured on the first page shown, and none past it.
    expect(cdp.received.filter((m) => m.method === 'Runtime.evaluate').map((m) => m.sessionId)).not.toContain('session-popup');
  });

  it('asks a daemon for its browser\'s CDP endpoint once, however often its window is viewed', async () => {
    const cdp = await fakeBrowser(['one']);
    running(session);
    const daemon = await fakeServer();
    writeState(session, 'stream', daemon.port);
    enqueueSpawnResults([{ stdout: `ws://127.0.0.1:${cdp.port}/devtools/browser/abc\n` }]);
    const host = makeHost();
    hosts.push(host);
    for (let i = 0; i < 2; i++) {
      const { url } = await ab(host, { op: 'view', stream: daemon.port, headed: true }, { session });
      const viewer = await openViewer(url!);
      await vi.waitFor(() => expect(viewer.states).toContainEqual({ type: 'tabs', tabs: [{ tabId: 'one', url: 'https://one.example/', title: 'one', active: false }] }));
      viewer.socket.close();
    }
    expect(cdpVerbs()).toEqual([[['get', 'cdp-url'], { cwd: neutralBrowserCwd(), env: expect.any(Object), timeoutMs: 10_000 }]]);
  });

  it('ends a viewer whose stream accepts but never answers the upgrade, closing its connection', async () => {
    const { port, server } = await listen();
    const hung: Promise<void>[] = [];
    // Read, so the host's end of the connection reaches this end.
    server.on('connection', (tcp) => { tcp.resume(); hung.push(new Promise((resolve) => tcp.once('close', () => resolve()))); });
    try {
      const viewer = await view(port);
      expect(await viewer.closed).toBe(1011);
      await vi.waitFor(() => expect(hung).toHaveLength(1));
      await hung[0];
    } finally {
      await closeServer(server);
    }
  }, 10_000);

  it('dials no CDP endpoint off loopback', async () => {
    running(session);
    const daemon = await fakeServer();
    writeState(session, 'stream', daemon.port);
    enqueueSpawnResults([{ stdout: 'ws://10.0.0.1:9222/devtools/browser/abc\n' }]);
    const log = vi.fn();
    const host = makeHost(createAgentBrowserProvider({ log }));
    hosts.push(host);
    const { url } = await ab(host, { op: 'view', stream: daemon.port, headed: true }, { session });
    await openViewer(url!);
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith('[agent-browser] refused a CDP endpoint off loopback: ws://10.0.0.1:9222/devtools/browser/abc'));
  });
});

describe('agent-browser host captures', () => {
  useTempSocketDir('dormouse-ab-shot-test-');
  const b = { session: 'dormouse_1_default', binaryPath: '/usr/local/bin/agent-browser' };
  beforeEach(() => { running(b.session); });
  // Stand in for agent-browser writing the frame where it is told, once
  // `release` lets it: each capture writes the next byte.
  function writesFrames() {
    let shots = 0;
    let gate: Promise<void> | null = null;
    let open = () => {};
    spawnMock.mockImplementation(async (_binary: string, args: string[]) => {
      await gate;
      writeFileSync(args[3], Uint8Array.from([0xff, 0xd8, ++shots]));
      return spawnResult({});
    });
    return {
      hold: () => { gate = new Promise((resolve) => { open = resolve; }); },
      release: () => { gate = null; open(); },
    };
  }
  const take = (captures: BrowserCaptures, provider = createAgentBrowserProvider()) => captures.take(b.session, (file) => provider.screenshot(b, file));

  // The frame is a picture of the user's authenticated browser, written by an
  // external process under the ambient umask. A derivable path straight in
  // os.tmpdir() let any other local account read every frame, or pre-create the
  // name as a symlink and have agent-browser clobber the target.
  it('captures into a fresh private, unguessable file per capture, read back and deleted, bounded', async () => {
    writesFrames();
    const captures = createBrowserCaptures();
    expect([...await take(captures)]).toEqual([0xff, 0xd8, 1]);
    const [binary, args, options] = spawnMock.mock.calls[0] as [string, string[], unknown];
    const file = args[3];
    expect(binary).toBe(b.binaryPath);
    expect(args).toEqual(['--session', b.session, 'screenshot', file, '--screenshot-format', 'jpeg', '--screenshot-quality', '85']);
    // Past the CLI's 25s action timeout, so a wedged capture cannot pin its slot.
    expect(options).toEqual({ cwd: neutralBrowserCwd(), env: expect.any(Object), timeoutMs: 30_000 });
    expect(file).not.toContain(b.session);
    expect(existsSync(file)).toBe(false);
    const dir = dirname(file);
    expect(dir).not.toBe(tmpdir());
    if (process.platform !== 'win32') expect(statSync(dir).mode & 0o777).toBe(0o700);
    // Never a name another capture wrote, and nothing left behind.
    expect([...await take(captures)]).toEqual([0xff, 0xd8, 2]);
    expect((spawnMock.mock.calls[1][1] as string[])[3]).not.toBe(file);
    expect(await fsp.readdir(dir)).toEqual([]);
    // No frame of the user's browser outlives the host that took it.
    await captures.remove();
    expect(existsSync(dir)).toBe(false);
  });

  it('deletes the frame of a capture that failed or was killed after writing it', async () => {
    let file = '';
    spawnMock.mockImplementation(async (_binary: string, args: string[]) => {
      file = args[3];
      writeFileSync(file, Uint8Array.from([0xff, 0xd8]));
      return { ok: false, error: { code: 'ETIMEDOUT', message: 'screenshot timed out' } };
    });
    const captures = createBrowserCaptures();
    await expect(take(captures)).rejects.toThrow('timed out');
    expect(file).not.toBe('');
    expect(existsSync(file)).toBe(false);
    await captures.remove();
  });

  it('joins a capture of the browser already running, and none it was told to forget', async () => {
    const frames = writesFrames();
    const captures = createBrowserCaptures();
    frames.hold();
    const joined = [take(captures), take(captures)];
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(1));
    // Its browser closed or relaunched: the next capture is a fresh one, in a
    // file the running one cannot overwrite.
    captures.forget(b.session);
    const fresh = take(captures);
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(2));
    frames.release();
    const [first, second] = await Promise.all(joined);
    expect(second).toBe(first);
    expect(await fresh).not.toBe(first);
    expect((spawnMock.mock.calls[1][1] as string[])[3]).not.toBe((spawnMock.mock.calls[0][1] as string[])[3]);
    await captures.remove();
  });

  it('fails a capture whose directory it could not create, and retries it the next time', async () => {
    // `??=` on the mkdtemp promise would memoize a rejection, so one transient
    // EACCES/ENOSPC on tmpdir would disable screenshots for the whole process.
    const mkdtemp = vi.spyOn(fsp, 'mkdtemp').mockRejectedValueOnce(new Error('ENOSPC: no space left on device'));
    writesFrames();
    const captures = createBrowserCaptures();
    await expect(take(captures)).rejects.toThrow('ENOSPC');
    expect(spawnMock).not.toHaveBeenCalled(); // never spawned without a path
    mkdtemp.mockRestore();
    expect([...await take(captures)]).toEqual([0xff, 0xd8, 1]);
    await captures.remove();
  });

});

describe('agent-browser host binary', () => {
  useTempSocketDir('dormouse-ab-binary-test-');
  beforeEach(() => { running('sess'); });

  // `binaryPath` crosses from the webview realm and off the persisted session
  // blob, so an unchecked one is arbitrary local execution in the extension host
  // or the Tauri sidecar. The gate is at the spawn, so it covers attach /
  // open / popOut too — the entry points the subcommand allowlist never saw.
  it('refuses a caller-supplied binary path that is not an agent-browser', async () => {
    enqueueSpawnResults([{}]);
    const host = makeHost();

    await ab(host, { op: 'history', dir: 'reload' }, { session: 'sess', binaryPath: '/usr/bin/curl' });

    expect(spawnMock).toHaveBeenCalledTimes(1);
    // Fell through to the host's own candidate rather than spawning curl.
    expect(spawnMock.mock.calls[0][0]).toBe('/test/bin/agent-browser');
  });

  it('accepts an absolute path to an agent-browser, including its Windows shims', async () => {
    for (const candidate of ['/opt/homebrew/bin/agent-browser', 'C:\\tools\\agent-browser.cmd']) {
      spawnMock.mockReset();
      enqueueSpawnResults([{}]);
      const host = makeHost();
      await ab(host, { op: 'history', dir: 'reload' }, { session: 'sess', binaryPath: candidate });
      expect(spawnMock.mock.calls[0][0]).toBe(candidate);
    }
  });
});

// `parseBrowserRequest` in browser-host.ts says why every field is checked.
describe('agent-browser host requests', () => {
  useTempSocketDir('dormouse-ab-argv-test-');
  const session = { session: 'dormouse_1_gui-abc' };
  beforeEach(() => { running(session.session); });

  it('renders each operation to exactly one fixed argv', async () => {
    const shapes: [BrowserOp, string[]][] = [
      [{ op: 'navigate', url: 'https://example.com/path?q=1' }, ['open', 'https://example.com/path?q=1']],
      [{ op: 'navigate', url: 'http://localhost:5173/' }, ['open', 'http://localhost:5173/']],
      [{ op: 'history', dir: 'back' }, ['back']],
      [{ op: 'history', dir: 'forward' }, ['forward']],
      [{ op: 'history', dir: 'reload' }, ['reload']],
      [{ op: 'close' }, ['close']],
      [{ op: 'tab', action: 'select', tabId: 't2' }, ['tab', 't2']],
      [{ op: 'tab', action: 'close', tabId: 't2' }, ['tab', 'close', 't2']],
      [{ op: 'tab', action: 'new' }, ['tab', 'new']],
      [{ op: 'tab', action: 'new', url: 'https://example.com/' }, ['tab', 'new', 'https://example.com/']],
      [{ op: 'viewport', width: 1280, height: 720, dpr: 2 }, ['set', 'viewport', '1280', '720', '2']],
      [{ op: 'viewport', width: 801, height: 599, dpr: 1.100000023841858 }, ['set', 'viewport', '801', '599', '1.100000023841858']],
    ];
    const host = makeHost();
    for (const [op, argv] of shapes) {
      spawnMock.mockReset();
      enqueueSpawnResults([{}]);
      expect(await ab(host, op, session)).toEqual({ ok: true });
      expect(spawnMock.mock.calls[0][1]).toEqual(['--session', 'dormouse_1_gui-abc', ...argv]);
    }
  });

  it('refuses a size-only write when eval returns no DPR instead of resetting it to 1', async () => {
    enqueueSpawnResults([{ stdout: '{"success":true,"data":{}}' }, {}]);
    const result = await ab(makeHost(), { op: 'viewport', width: 800, height: 600 }, session);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('DPR') });
    expect(spawnMock.mock.calls.map(([, args]) => args.slice(2))).toEqual([['eval', 'devicePixelRatio', '--json']]);
  });

  it('ends a call on a live daemon at a bound, so a wedged CLI cannot hold its browser', async () => {
    const host = makeHost();
    for (const op of [{ op: 'navigate', url: 'https://example.com/' }, { op: 'history', dir: 'back' }, { op: 'viewport', width: 800, height: 600, dpr: 1 }] as BrowserOp[]) {
      spawnMock.mockReset();
      enqueueSpawnResults([{}]);
      expect(await ab(host, op, session)).toEqual({ ok: true });
      expect(spawnMock.mock.calls[0][2]).toEqual({ cwd: neutralBrowserCwd(), env: expect.any(Object), timeoutMs: 30_000 });
    }
  });

  it('refuses any other request, including a field carrying options', async () => {
    const refused: unknown[] = [
      { op: 'navigate', url: '--executable-path=/tmp/evil' },
      { op: 'navigate', url: ' https://example.com/' },
      { op: 'navigate', url: 'file:///etc/passwd' },
      { op: 'navigate', url: 'javascript:alert(1)' },
      { op: 'viewport', width: 100, height: 100, dpr: 11 },
      { op: 'viewport', width: 100, height: 100, dpr: 0 },
      { op: 'viewport', width: 100.5, height: 100 },
      { op: 'viewport', width: 100, height: 100.5 },
      { op: 'viewport', width: '100', height: 100, dpr: 1 },
      { op: 'history', dir: '--profile' },
      { op: 'tab', action: 'select', tabId: 'new' },
      { op: 'tab', action: 'select', tabId: '--extension' },
      { op: 'tab', action: 'close', tabId: '--args=--disable-web-security' },
      { op: 'tab', action: 'list', tabId: 't2' },
      { op: 'tab', action: 'select', tabId: 'keep' },
      { op: 'tab', action: 'new', url: '--executable-path=/tmp/evil' },
      { op: 'tab', action: 'new', url: ' https://example.com/' },
      { op: 'tab', action: 'new', url: 'file:///etc/passwd' },
      { op: 'tab', action: 'new', url: 'javascript:alert(1)' },
      { op: 'tab', action: 'new', url: 42 },
      { op: 'screenshotTo', path: '/Users/someone/.zshrc' },
      { op: 'eval', script: 'document.cookie' },
      // The webview holds no CDP, captures nothing itself, and names no port to dial but a stream's.
      { op: 'cdpUrl' },
      { op: 'screenshot' },
      { op: 'streamUrl', port: 9222 },
      { op: 'view', stream: -1 },
      { op: 'view', stream: 1.5 },
      { op: 'view' },
      { op: 'constructor' },
      {},
    ];
    const host = makeHost();
    for (const op of refused) {
      const result = await host.request({ provider: 'agent-browser', binding: session, ...(op as object) });
      expect(result.ok, JSON.stringify(op)).toBe(false);
      expect(spawnMock, JSON.stringify(op)).not.toHaveBeenCalled();
    }
    for (const raw of [null, 'navigate https://example.com/', { provider: 'lynx', binding: session, op: 'close' }]) {
      expect((await host.request(raw)).ok).toBe(false);
    }
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('refuses an option-shaped or path-shaped session on every operation', async () => {
    const host = makeHost();
    const ops: BrowserOp[] = [
      { op: 'close' },
      { op: 'edit', edit: 'copy' },
      { op: 'view', stream: 4321 },
      { op: 'attach', url: 'https://example.com/' },
      { op: 'launch', url: 'https://example.com/', headed: true },
      { op: 'launch', url: 'https://example.com/', headed: false },
    ];
    for (const session of ['--executable-path', '-x', '../../tmp/evil', 'a/b', 'a\\b', 'a\nb', '']) {
      for (const op of ops) {
        expect(await ab(host, op, { session })).toEqual({ ok: false, error: 'a valid session name is required' });
      }
    }
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('refuses a new session\'s URL that is not http(s), and relaunches a named one at about:blank instead', async () => {
    const host = makeHost();
    expect(await ab(host, { op: 'launch', url: '--executable-path=/tmp/evil', headed: false })).toEqual({ ok: false, error: 'Browser navigation requires an http(s) URL' });
    expect(await ab(host, { op: 'launch', url: 'file:///etc/passwd', headed: false })).toEqual({ ok: false, error: 'Browser navigation requires an http(s) URL' });
    expect(spawnMock).not.toHaveBeenCalled();

    const calls = mockSpawnByCommand({
      close: () => ({}),
      '--headed open': () => ({ code: 1, stderr: 'boom' }),
    });
    await ab(host, { op: 'launch', url: '--executable-path=/tmp/evil', headed: true }, { session: 'dormouse_1_default' });
    expect(calls).toContainEqual(['--session', 'dormouse_1_default', '--headed', 'open', 'about:blank']);
    expect(calls.flat()).not.toContain('--executable-path=/tmp/evil');
  });
});

describe('agent-browser host edit ops', () => {
  useTempSocketDir('dormouse-ab-edit-test-');
  beforeEach(() => { running('sess'); });

  // `op` is a TypeScript type, not a runtime check — it arrives from webview IPC
  // (`vscode-ext/src/message-router.ts`, `standalone/sidecar/main.js`) with no
  // validation. A plain-object lookup resolves inherited keys, so an `op` naming
  // an `Object.prototype` member selected a script the table never listed and
  // reached the daemon's `eval`, which is exactly what `EDIT_SCRIPTS`'s own
  // comment says cannot happen.
  it('refuses an edit op that is only an inherited property of the script table', async () => {
    const host = makeHost();

    for (const op of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
      expect(await ab(host, { op: 'edit', edit: op as never }, { session: 'sess' })).toEqual({
        ok: false,
        error: `unknown edit op '${op}'`,
      });
    }
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('still runs the three ops the table does own', async () => {
    for (const op of ['selectAll', 'copy', 'cut'] as const) {
      spawnMock.mockReset();
      enqueueSpawnResults([{ stdout: JSON.stringify({ success: true, data: { result: 'x' } }) }]);
      const host = makeHost();

      expect((await ab(host, { op: 'edit', edit: op }, { session: 'sess' })).ok).toBe(true);
      // `eval` with the table's script, not a stringified prototype member.
      const args = spawnMock.mock.calls[0][1] as string[];
      expect(args.slice(0, 3)).toEqual(['--session', 'sess', 'eval']);
      expect(typeof args[3]).toBe('string');
      expect(args[3]).toContain('document');
    }
  });
});

describe('agent-browser shell environment', () => {
  useTempSocketDir('dor-ab-env-');
  it('uses the binding environment for daemon proof and commands', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dor-ab-shell-'));
    const { port, server } = await listen();
    const provider = createAgentBrowserProvider();
    const env = { PATH: '/shell/bin', AGENT_BROWSER_SOCKET_DIR: dir, PRIVATE: 'secret' };
    const binding = provider.bind({ session: 'shell-env', cwd: dir, binaryPath: '/shell/bin/agent-browser', env });
    writeFileSync(join(dir, 'shell-env.pid'), String(process.pid));
    writeFileSync(join(dir, 'shell-env.stream'), String(port));
    try {
      expect(await provider.find(binding)).toEqual({ stream: port });
      enqueueSpawnResults([{}]);
      await provider.act(binding, { op: 'history', dir: 'reload' });
      expect(spawnMock.mock.calls[0][2]).toEqual({ cwd: neutralBrowserCwd(), env: { ...env, AGENT_BROWSER_IDLE_TIMEOUT_MS: '3600000' }, timeoutMs: 30_000 });
    } finally {
      await closeServer(server);
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  // With no binding environment a spawn runs under the host's own.
  it.each([
    ['unset', undefined, '3600000'],
    ['empty', '', '3600000'],
    ['disabled', '0', '0'],
    ['the user\'s own', '60000', '60000'],
  ])('sets a finite idle fallback and honors a user override: %s', async (_what, set, given) => {
    vi.stubEnv('AGENT_BROWSER_IDLE_TIMEOUT_MS', set);
    onTestFinished(() => { vi.unstubAllEnvs(); });
    enqueueSpawnResults([{}]);
    await createAgentBrowserProvider().open({ session: 'idle' }, 'http://localhost:5173/', false);
    const { env } = spawnMock.mock.calls[0][2];
    expect(env.AGENT_BROWSER_IDLE_TIMEOUT_MS).toBe(given);
    expect(env.AGENT_BROWSER_SOCKET_DIR).toBe(process.env.AGENT_BROWSER_SOCKET_DIR);
  });

  // The CLI's own order: the override, then `$XDG_RUNTIME_DIR/agent-browser`,
  // then the home directory, each under `namespaces/<name>/run` with a namespace.
  it.each([
    ['the runtime directory', { XDG_RUNTIME_DIR: '<root>/xdg' }, 'xdg/agent-browser'],
    ['the override over the runtime directory', { AGENT_BROWSER_SOCKET_DIR: '<root>/override', XDG_RUNTIME_DIR: '<root>/xdg' }, 'override'],
    ['the home directory for an empty runtime directory', { XDG_RUNTIME_DIR: '', HOME: '<root>/home', USERPROFILE: '<root>/home' }, 'home/.agent-browser'],
    ['a namespace under the runtime directory', { XDG_RUNTIME_DIR: '<root>/xdg', AGENT_BROWSER_NAMESPACE: 'mine' }, 'xdg/agent-browser/namespaces/mine/run'],
  ])('reads the daemon\'s state files from %s', async (_what, vars, under) => {
    const root = mkdtempSync(join(tmpdir(), 'dor-ab-dir-'));
    const env: Record<string, string> = { PATH: '/shell/bin', HOME: join(root, 'unused'), USERPROFILE: join(root, 'unused') };
    for (const [key, value] of Object.entries(vars)) env[key] = value.replace('<root>', root);
    const dir = join(root, under);
    mkdirSync(dir, { recursive: true });
    const { port, server } = await listen();
    const provider = createAgentBrowserProvider();
    const binding = provider.bind({ session: 'xdg-env', cwd: root, binaryPath: '/shell/bin/agent-browser', env });
    writeFileSync(join(dir, 'xdg-env.pid'), String(process.pid));
    writeFileSync(join(dir, 'xdg-env.stream'), String(port));
    try {
      expect(await provider.find(binding)).toEqual({ stream: port });
    } finally {
      await closeServer(server);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });
});
