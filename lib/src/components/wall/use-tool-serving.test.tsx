// @vitest-environment jsdom
/**
 * The serving decision (`docs/specs/dor-tool.md` -> Serving). This logic had no
 * test at all before autobind, which is how "framing the lowest-numbered port"
 * survived as an unstated rule.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakePtyAdapter, setPlatform } from '../../lib/platform';
import { recordToolAnnounce, resetToolAnnounces } from '../../lib/tool-announce-store';
import { recordToolEvents } from '../../lib/tool-events';
import { TerminalProtocolParser } from '../../lib/terminal-protocol';
import { BACKOFF_AFTER_MS, MAX_POLL_MS, useToolServing } from './use-tool-serving';
import { surfaceKindFromParams, toolFirstLoadUrl } from './browser-surface';
import { retargetToolLeaf } from './preview-slot';
import { captureToolParams } from './tool-transfer';
import { becomeTerminalMeta, createLathWallEngine, toolLeafMeta } from './lath-wall-engine';
import type { OpenPort } from '../../lib/platform/types';

const controllerMocks = vi.hoisted(() => ({
  closeBrowserSurface: vi.fn(),
}));

vi.mock('./agent-browser-surface-controller', () => controllerMocks);

const POLL_MS = 1500;

/** The object a first load's `rehydrate` parameter carries. */
const handed = (url: unknown) => JSON.parse(Buffer.from(new URL(String(url)).searchParams.get('rehydrate')!, 'base64url').toString('utf8'));

function tcp(port: number): OpenPort {
  return { protocol: 'tcp', family: 'IPv4', address: '127.0.0.1', port, pid: 1 };
}

/** A real engine holding one tool leaf, the way the Wall builds one. */
function toolEngine(params: Record<string, unknown>) {
  const lath = createLathWallEngine();
  lath.store.addLeaf('tool-1', toolLeafMeta('Tool', params), null);
  const updateParams = vi.spyOn(lath.store, 'updateParams');
  const state = {
    get params() { return (lath.getMeta('tool-1')?.params ?? {}) as Record<string, unknown>; },
    /** Write params the way anything outside the hook does — a URL-bar
     *  navigation, a restore — since the store owns them. */
    set(patch: Record<string, unknown>) { lath.store.updateParams('tool-1', patch); },
  };
  return { lath, state, updateParams };
}

let container: HTMLDivElement;
let root: Root;
let currentCommand: string | null = 'x';
let runId = 0;

vi.mock('../../lib/terminal-registry', async () => ({
  UNNAMED_PANEL_TITLE: (await import('../../lib/terminal-state')).UNNAMED_PANEL_TITLE,
  getTerminalPaneState: () => ({ currentCommand: currentCommand === null ? null : { id: `${runId}-${currentCommand}`, rawCommandLine: currentCommand } }),
}));

beforeEach(() => {
  vi.useFakeTimers();
  resetToolAnnounces();
  currentCommand = 'x';
  runId = 0;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Mount the hook with a scripted sequence of scan results, one per tick. */
async function run(params: Record<string, unknown>, scans: OpenPort[][]) {
  const { lath, state, updateParams } = toolEngine(params);
  let call = 0;
  const platform = new FakePtyAdapter() as FakePtyAdapter & { getOpenPorts: () => Promise<OpenPort[]> };
  platform.getOpenPorts = vi.fn(async () => scans[Math.min(call++, scans.length - 1)] ?? []);
  setPlatform(platform);

  const doorsRef = { current: [] };
  function Probe() {
    useToolServing({ lath, doorsRef });
    return null;
  }
  await act(async () => { root.render(<Probe />); });
  // One tick per scripted scan, past the initial immediate tick.
  for (let i = 1; i < scans.length; i += 1) {
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
  }
  return { lath, state, updateParams, platform };
}

it('frames the host-checked address when another server shadows IPv6 localhost', async () => {
  const listener: OpenPort = { ...tcp(5173), family: 'IPv6', address: '::', connectAddress: '127.0.0.1' };
  const { state } = await run({ surfaceType: 'tool', command: 'x', toolRender: 'agent-browser-screencast', toolPort: 'auto' }, [[listener], [listener]]);
  expect(state.params.url).toBe('http://127.0.0.1:5173/');
});

it('keeps waiting when every loopback address for the wildcard is shadowed', async () => {
  const listener: OpenPort = { ...tcp(5173), family: 'IPv6', address: '::', connectAddress: null };
  const { state } = await run({ surfaceType: 'tool', command: 'x', toolRender: 'iframe', toolPort: 'auto' }, [[listener], [listener]]);
  expect(state.params.url).toBeUndefined();
});

describe('port: announced', () => {
  const announced = { surfaceType: 'tool', command: 'x', toolPort: 'announced' };

  it('uses a same-origin announced path and follows path changes without resetting navigation', async () => {
    const announce = { port: 6006, path: '/first/view', name: null, key: null, dehydrate: false };
    recordToolAnnounce('tool-1', announce);
    const { state } = await run(announced, [[tcp(6006)]]);
    expect(state.params.url).toBe('http://127.0.0.1:6006/first/view');
    state.params.url = 'http://127.0.0.1:6006/first/edited';
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(state.params.url).toBe('http://127.0.0.1:6006/first/edited');
    recordToolAnnounce('tool-1', { ...announce, path: '/second/view' });
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(state.params.url).toBe('http://127.0.0.1:6006/second/view');
  });

  it('reopens an existing browser in its own session, deferring Workspace transfer until it binds', async () => {
    const { lath, state } = toolEngine({
      ...announced, toolRender: 'agent-browser-screencast', renderMode: 'agent-browser-screencast',
      session: 'existing-browser', url: 'http://127.0.0.1:6006/', toolAnnouncedPort: 6006,
      binaryPath: '/opt/custom-agent-browser',
    });
    setPlatform(Object.assign(new FakePtyAdapter(), { getOpenPorts: vi.fn(async () => [tcp(6007)]) }));
    recordToolAnnounce('tool-1', { port: 6007, name: null, key: null, dehydrate: false });
    const doorsRef = { current: [] };
    function Probe() { useToolServing({ lath, doorsRef }); return null; }
    await act(async () => root.render(<Probe />));

    // The pane's controller opens the new destination in the session and binary
    // it had, and binds the session once the browser is up.
    expect(state.params).toMatchObject({ url: 'http://127.0.0.1:6007/', launchSession: 'existing-browser', binaryPath: '/opt/custom-agent-browser' });
    expect(state.params.session).toBeUndefined();
    expect(() => captureToolParams(lath, ['tool-1'])).toThrow('Wait for the Tool browser to connect');
    state.set({ session: 'existing-browser' });
    expect(captureToolParams(lath, ['tool-1'])['tool-1'].session).toBe('existing-browser');
  });

  it('hands a held state to the run\'s first load alone, after the announced path\'s own query, and remembers the bare URL', async () => {
    const announce = { port: 6006, path: '/cap/view?theme=dark', name: null, key: null, dehydrate: true };
    recordToolAnnounce('tool-1', announce);
    const held = { state: '{"mode":"source","top":12}', fragment: 'set up' };
    const { state } = await run({ ...announced, toolRehydrate: held }, [[tcp(6006)]]);
    expect(state.params.url).toBe('http://127.0.0.1:6006/cap/view?theme=dark');
    const first = new URL(String(state.params.toolFirstLoad));
    expect(`${first.origin}${first.pathname}`).toBe('http://127.0.0.1:6006/cap/view');
    expect(first.search).toMatch(/^\?theme=dark&rehydrate=[^&]+$/);
    expect(handed(first)).toEqual({ v: 1, state: { mode: 'source', top: 12 }, fragment: 'set up', proof: state.params.toolOpenProof });
    expect(state.params.toolRehydrate).toBeUndefined();
    // A later commit in the same run (a changed path) carries nothing, and drops a first load not yet spent.
    recordToolAnnounce('tool-1', { ...announce, path: '/cap/other' });
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(state.params.url).toBe('http://127.0.0.1:6006/cap/other');
    expect(state.params.toolFirstLoad).toBeUndefined();
  });

  it('keeps a held state for the run that starts next, and drops it once that run ends without serving', async () => {
    const held = { state: '1' };
    currentCommand = null;
    const { state } = await run({ ...announced, toolRehydrate: held }, [[]]);
    // No run yet: held for the one about to start.
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(state.params.toolRehydrate).toMatchObject(held);
    currentCommand = 'x';
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(state.params.toolRehydrate).toMatchObject(held);
    // The run that claimed it ends without ever serving a page.
    currentCommand = null;
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(state.params.toolRehydrate).toBeUndefined();
  });

  it('drops a held state when the host replaces the run that claimed it', async () => {
    const { state } = await run({ ...announced, toolRehydrate: { fragment: 'h' } }, [[]]);
    expect(state.params.toolRehydrate).toMatchObject({ fragment: 'h' });
    runId += 1;
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(state.params.toolRehydrate).toBeUndefined();
  });

  it('hands the held state to a Tool whose announced path names its own rehydrate parameter, which is ignored', async () => {
    // Transfer content bypasses the parser; the path check still applies.
    recordToolAnnounce('tool-1', { port: 6006, path: '/cap/view?rehydrate=mine', name: null, key: null, dehydrate: true });
    const { state } = await run({ ...announced, toolRehydrate: { fragment: 'h' } }, [[tcp(6006)]]);
    expect(state.params.url).toBe('http://127.0.0.1:6006/');
    expect(toolFirstLoadUrl(state.params.toolFirstLoad, String(state.params.url))).toBe(state.params.toolFirstLoad);
  });

  it('hands each run\'s first load an open proof of its own, kept through that run\'s later commits', async () => {
    const announce = { port: 6006, path: '/cap/view', name: null, key: null, dehydrate: true };
    recordToolAnnounce('tool-1', announce);
    const { state } = await run(announced, [[tcp(6006)]]);
    expect(state.params.url).toBe('http://127.0.0.1:6006/cap/view');
    const proof = state.params.toolOpenProof;
    expect(proof).toMatch(/^[\w-]{1,64}$/);
    expect(handed(state.params.toolFirstLoad)).toEqual({ v: 1, proof });
    recordToolAnnounce('tool-1', { ...announce, path: '/cap/other' });
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(state.params).toMatchObject({ url: 'http://127.0.0.1:6006/cap/other', toolOpenProof: proof });
    expect(state.params.toolFirstLoad).toBeUndefined();
    // The next run is framed afresh, with a new proof.
    runId += 1;
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(state.params.toolOpenProof).toBeUndefined();
    recordToolAnnounce('tool-1', announce);
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(state.params.url).toBe('http://127.0.0.1:6006/cap/view');
    expect(handed(state.params.toolFirstLoad).proof).toBe(state.params.toolOpenProof);
    expect(state.params.toolOpenProof).not.toBe(proof);
  });

  it('launches a first browser in the Tool\'s own session', async () => {
    recordToolAnnounce('tool-1', { port: 6006, name: null, key: null, dehydrate: false });
    const { state } = await run({ ...announced, toolRender: 'agent-browser-screencast' }, [[tcp(6006)]]);
    expect(state.params).toMatchObject({ url: 'http://127.0.0.1:6006/', renderMode: 'agent-browser-screencast', launchSession: 'dormouse_1_tool-tool-1' });
    expect(state.params.session).toBeUndefined();
  });

  it('frames nothing without an announcement, however many ports bind, and never scans for one', async () => {
    const { state, platform } = await run(announced, [[tcp(6006)], [tcp(6006)], [tcp(6006)]]);
    expect(state.params.url).toBeUndefined();
    expect(state.params.toolPortConflict).toBeUndefined();
    expect(platform.getOpenPorts).not.toHaveBeenCalled();
  });

  it('frames the announced port', async () => {
    recordToolAnnounce('tool-1', { port: 6006, name: null, key: null, dehydrate: false });
    const { state } = await run(announced, [[tcp(6006)]]);
    expect(state.params.url).toBe('http://127.0.0.1:6006/');
  });

  it('does not undo URL-bar navigation while the announcement is unchanged', async () => {
    recordToolAnnounce('tool-1', { port: 6006, name: null, key: null, dehydrate: false });
    const { state, platform } = await run(announced, [[tcp(6006)]]);
    state.set({ url: 'https://example.com/docs' });

    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });

    expect(state.params.url).toBe('https://example.com/docs');
    expect(platform.getOpenPorts).toHaveBeenCalledTimes(1);
  });

  it('replaces the announcement whole, but for the page shown and the key', async () => {
    recordToolAnnounce('tool-1', { port: 6006, path: '/view', name: null, key: ['a'], dehydrate: false });
    const { state } = await run({ ...announced, toolName: 'named' }, [[tcp(6006)]]);
    expect(state.params).toMatchObject({ url: 'http://127.0.0.1:6006/view', toolKey: ['named', 'a'] });
    // No port: the page stays, and so does the key, a Dormouse extension.
    recordToolAnnounce('tool-1', { port: null, name: null, key: null, dehydrate: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(state.params).toMatchObject({ url: 'http://127.0.0.1:6006/view', toolKey: ['named', 'a'] });
    // The same port without a path: the path returns to its default.
    recordToolAnnounce('tool-1', { port: 6006, name: null, key: null, dehydrate: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(state.params).toMatchObject({ url: 'http://127.0.0.1:6006/', toolKey: ['named', 'a'] });
  });

  it('re-points a live browser when the announced port changes', async () => {
    recordToolAnnounce('tool-1', { port: 6006, name: null, key: null, dehydrate: false });
    const { state, platform } = await run(announced, [[tcp(6006)]]);
    expect(state.params.url).toBe('http://127.0.0.1:6006/');

    recordToolAnnounce('tool-1', { port: 6007, name: null, key: null, dehydrate: false });
    platform.getOpenPorts = vi.fn(async () => [tcp(6007)]);
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });

    expect(state.params.url).toBe('http://127.0.0.1:6007/');
  });

  it('frames nothing when the announced port never binds', async () => {
    recordToolAnnounce('tool-1', { port: 9999, name: null, key: null, dehydrate: false });
    const { state } = await run(announced, [[tcp(6006)], [tcp(6006)]]);
    expect(state.params.url).toBeUndefined();
  });

  it('lets an announcement override even in auto mode', async () => {
    recordToolAnnounce('tool-1', { port: 1420, name: null, key: null, dehydrate: false });
    const { state } = await run({ ...announced, toolPort: 'auto' }, [[tcp(1420), tcp(1422)]]);
    expect(state.params.url).toBe('http://127.0.0.1:1420/');
    expect(state.params.toolPortConflict).toBeUndefined();
  });
});

describe('an announcement scans at once', () => {
  const announced = { surfaceType: 'tool', command: 'x', toolPort: 'announced' };
  const auto = { ...announced, toolPort: 'auto' };
  const announce = (port: number | null, key: string[] | null = null) =>
    ({ port, name: null, key, dehydrate: false });

  it('frames the announced port before the next poll', async () => {
    const { state, platform } = await run(announced, [[tcp(6006)]]);
    expect(state.params.url).toBeUndefined();

    await act(async () => { recordToolAnnounce('tool-1', announce(6006)); });

    expect(state.params.url).toBe('http://127.0.0.1:6006/');
    expect(platform.getOpenPorts).toHaveBeenCalledTimes(1);
  });

  it('scans an announcement that lands mid-tick once that tick settles', async () => {
    const { lath, state } = toolEngine(auto);
    const gate = Promise.withResolvers<OpenPort[]>();
    const platform = new FakePtyAdapter();
    platform.getOpenPorts = vi.fn()
      .mockImplementationOnce(() => gate.promise)
      .mockImplementation(async () => [tcp(6006)]);
    setPlatform(platform);
    function Probe() { useToolServing({ lath, doorsRef: { current: [] } }); return null; }
    await act(async () => root.render(<Probe />));

    // The first tick decided its scan before the announcement existed.
    await act(async () => { recordToolAnnounce('tool-1', announce(6006)); });
    await act(async () => gate.resolve([tcp(6006)]));

    expect(state.params.url).toBe('http://127.0.0.1:6006/');
    expect(platform.getOpenPorts).toHaveBeenCalledTimes(2);
  });

  it('frames nothing when the announced port is absent from the scan, and the poll retries', async () => {
    const { state, platform } = await run(announced, [[tcp(6006)]]);

    await act(async () => { recordToolAnnounce('tool-1', announce(9999)); });
    expect(state.params.url).toBeUndefined();
    expect(platform.getOpenPorts).toHaveBeenCalledTimes(1);

    // Saying it again is not news: only the poll retries it.
    await act(async () => { recordToolAnnounce('tool-1', announce(9999)); });
    expect(platform.getOpenPorts).toHaveBeenCalledTimes(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(platform.getOpenPorts).toHaveBeenCalledTimes(2);
    expect(state.params.url).toBeUndefined();
  });

  it('scans only the announcing Tool, leaving the others to the poll', async () => {
    // For autobind, two scans milliseconds apart would otherwise count as the
    // one unchanged tick it waits for, framing whichever port bound first.
    const lath = createLathWallEngine();
    lath.store.addLeaf('tool-a', toolLeafMeta('Tool', announced), null);
    lath.store.addLeaf('tool-b', toolLeafMeta('Tool', auto), { refId: 'tool-a', edge: 'right' });
    lath.store.addLeaf('tool-c', toolLeafMeta('Tool', announced), { refId: 'tool-b', edge: 'right' });
    recordToolAnnounce('tool-c', announce(9999)); // never binds
    const platform = new FakePtyAdapter();
    platform.getOpenPorts = vi.fn(async (id: string) => [tcp(id === 'tool-a' ? 6006 : 1422)]);
    setPlatform(platform);
    function Probe() { useToolServing({ lath, doorsRef: { current: [] } }); return null; }
    await act(async () => root.render(<Probe />));
    const paramsOf = (id: string) => lath.getMeta(id)?.params ?? {};

    await act(async () => { recordToolAnnounce('tool-a', announce(6006)); });
    expect(paramsOf('tool-a').url).toBe('http://127.0.0.1:6006/');
    expect(paramsOf('tool-b').url).toBeUndefined();
    expect(vi.mocked(platform.getOpenPorts!).mock.calls.map(([id]) => id)).toEqual(['tool-b', 'tool-c', 'tool-a']);

    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(paramsOf('tool-b').url).toBe('http://127.0.0.1:1422/');
  });

  it('never counts as an autobind settle tick', async () => {
    const { state, platform } = await run(auto, [[tcp(1422)]]);
    await act(async () => { recordToolAnnounce('tool-1', announce(9999)); });
    expect(platform.getOpenPorts).toHaveBeenCalledTimes(2);
    // Withdrawing the port hands the Tool back to autobind, which waits for the poll.
    await act(async () => { recordToolAnnounce('tool-1', announce(null)); });
    expect(platform.getOpenPorts).toHaveBeenCalledTimes(2);
    expect(state.params.url).toBeUndefined();

    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(state.params.url).toBe('http://127.0.0.1:1422/');
  });

  it('waits for the rest of the chunk, whose command start can retire the announcement', async () => {
    const { state, platform } = await run(announced, [[tcp(6006)]]);
    recordToolEvents('tool-1', new TerminalProtocolParser().process('\x1b]367;serve;{"v":1,"port":6006}\x07\x1b]633;C\x07').events);
    await act(async () => {});
    expect(platform.getOpenPorts).not.toHaveBeenCalled();
    expect(state.params.url).toBeUndefined();
  });

  it('ignores an announcement from a Session that is not a Tool of this Wall', async () => {
    const { platform } = await run(auto, [[tcp(6006)]]);
    await act(async () => { recordToolAnnounce('elsewhere', announce(6006)); });
    expect(platform.getOpenPorts).toHaveBeenCalledTimes(1);
  });

  it('drops an announcement still waiting when it unmounts mid-tick', async () => {
    const { lath, state } = toolEngine({ ...auto, toolName: 'named' });
    const gate = Promise.withResolvers<OpenPort[]>();
    const platform = new FakePtyAdapter();
    platform.getOpenPorts = vi.fn(() => gate.promise);
    setPlatform(platform);
    function Probe() { useToolServing({ lath, doorsRef: { current: [] } }); return null; }
    await act(async () => root.render(<Probe />));
    await act(async () => { recordToolAnnounce('tool-1', announce(6006, ['late'])); });
    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => gate.resolve([tcp(6006)]));
    expect(state.params.toolKey).toBeUndefined();
  });

  it('stops listening once unmounted', async () => {
    // A re-key is the part of a tick that runs before any scan or cancel check.
    const { state } = await run({ ...announced, toolName: 'named' }, [[tcp(6006)]]);
    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => { recordToolAnnounce('tool-1', announce(6006, ['late'])); });
    expect(state.params.toolKey).toBeUndefined();
  });
});

describe('port: auto (autobind)', () => {
  const auto = { surfaceType: 'tool', command: 'x', toolPort: 'auto' };

  it('waits for the port set to settle before framing', async () => {
    const { state } = await run(auto, [[tcp(6006)]]);
    // First sighting only — not committed yet.
    expect(state.params.url).toBeUndefined();
  });

  it('frames a sole port once the set is unchanged, at its bare URL: a command that announced nothing gets no open proof', async () => {
    const { state } = await run(auto, [[tcp(6006)], [tcp(6006)]]);
    expect(state.params.url).toBe('http://127.0.0.1:6006/');
    expect(state.params.renderMode).toBe('iframe');
    expect(state.params.toolFirstLoad).toBeUndefined();
    expect(state.params.toolOpenProof).toBeUndefined();
  });

  it('refuses two ports rather than tie-breaking', async () => {
    const { state } = await run(auto, [[tcp(6006), tcp(6007)], [tcp(6006), tcp(6007)]]);
    expect(state.params.url).toBeUndefined();
    expect(state.params.toolPortConflict).toEqual([6006, 6007]);
  });

  it('does not frame the bridge when vite binds a tick later', async () => {
    // The innerdogfood harness: the dev bridge (1422) binds before vite (1420).
    // Committing on first sighting would frame the JSON bridge permanently,
    // since a framed leaf is never scanned again. This is the regression that
    // motivates the settle window.
    const { state } = await run(auto, [[tcp(1422)], [tcp(1420), tcp(1422)], [tcp(1420), tcp(1422)]]);
    expect(state.params.url).toBeUndefined();
    expect(state.params.toolPortConflict).toEqual([1420, 1422]);
  });

  it('retires the conflict when the command exits, so a re-run re-decides', async () => {
    const { state, updateParams } = await run(auto, [[tcp(6006), tcp(6007)], [tcp(6006), tcp(6007)]]);
    expect(state.params.toolPortConflict).toEqual([6006, 6007]);
    currentCommand = null;
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(state.params.toolPortConflict).toBeUndefined();
    expect(updateParams).toHaveBeenCalledWith('tool-1', expect.objectContaining({ toolPortConflict: undefined }));
  });
});

describe('a Tool whose scans keep finding nothing', () => {
  const auto = { surfaceType: 'tool', command: 'x', toolPort: 'auto' };
  const announce = (port: number | null) => ({ port, name: null, key: null, dehydrate: false });

  it('is polled less often, yet still framed once it serves', async () => {
    let listening: OpenPort[] = [];
    const { state, platform } = await run(auto, [[]]);
    vi.mocked(platform.getOpenPorts).mockImplementation(async () => listening);
    const scans = () => vi.mocked(platform.getOpenPorts).mock.calls.length;

    // Every poll while a cold boot could still bind.
    await act(async () => { await vi.advanceTimersByTimeAsync(BACKOFF_AFTER_MS - POLL_MS); });
    expect(scans()).toBe(BACKOFF_AFTER_MS / POLL_MS);

    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); });
    const backedOff = scans();
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); });
    expect(scans() - backedOff).toBe(5 * 60_000 / MAX_POLL_MS);

    // A new announcement scans at once, and the poll retries it at its own pace.
    await act(async () => { recordToolAnnounce('tool-1', announce(9999)); });
    expect(scans()).toBe(backedOff + 5 * 60_000 / MAX_POLL_MS + 1);
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(scans()).toBe(backedOff + 5 * 60_000 / MAX_POLL_MS + 2);

    act(() => recordToolAnnounce('tool-1', announce(null)));
    listening = [tcp(6006)];
    await act(async () => { await vi.advanceTimersByTimeAsync(MAX_POLL_MS + POLL_MS); });
    expect(state.params.url).toBe('http://127.0.0.1:6006/');
  });
});

describe('an announcement overrides a committed conflict', () => {
  const auto = { surfaceType: 'tool', command: 'x', toolPort: 'auto' };

  it('frames the announced port after autobind has already refused', async () => {
    // The spec says the announcement always wins. A tool that names its port
    // *after* the set settled would otherwise be stuck on the conflict face for
    // the life of the command — told to announce a port it had just announced.
    const { lath, state, updateParams } = toolEngine(auto);
    let call = 0;
    const scans = [[tcp(1420), tcp(1422)], [tcp(1420), tcp(1422)], [tcp(1420), tcp(1422)]];
    const platform = new FakePtyAdapter() as FakePtyAdapter & { getOpenPorts: () => Promise<OpenPort[]> };
    platform.getOpenPorts = vi.fn(async () => scans[Math.min(call++, scans.length - 1)]);
    setPlatform(platform);

    const doorsRef = { current: [] };
    function Probe() {
      useToolServing({ lath, doorsRef });
      return null;
    }
    await act(async () => { root.render(<Probe />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(state.params.toolPortConflict).toEqual([1420, 1422]);

    // The tool announces late.
    recordToolAnnounce('tool-1', { port: 1420, name: null, key: null, dehydrate: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });

    expect(state.params.url).toBe('http://127.0.0.1:1420/');
    // The stale verdict must be cleared too: `toolFace` tests the conflict
    // before the url, so leaving it would keep the conflict card forward.
    expect(state.params.toolPortConflict).toBeUndefined();
    expect(updateParams).toHaveBeenCalledWith('tool-1', expect.objectContaining({ toolPortConflict: undefined }));
  });
});

describe('the settle memory resets on any exit (regression: PR #493 review)', () => {
  const auto = { surfaceType: 'tool', command: 'x', toolPort: 'auto' };

  it('does not commit the first port seen after a run that died mid-settle', async () => {
    // Run 1 sees only the bridge and dies before committing anything. Keeping
    // that port list would make run 2's first tick compare equal and frame the
    // bridge — the exact regression the settle window exists to prevent.
    const { lath, state } = toolEngine(auto);
    let call = 0;
    const scans = [[tcp(1422)], [tcp(1422)], [tcp(1422)]];
    const platform = new FakePtyAdapter() as FakePtyAdapter & { getOpenPorts: () => Promise<OpenPort[]> };
    platform.getOpenPorts = vi.fn(async () => scans[Math.min(call++, scans.length - 1)]);
    setPlatform(platform);

    const doorsRef = { current: [] };
    function Probe() {
      useToolServing({ lath, doorsRef });
      return null;
    }
    await act(async () => { root.render(<Probe />); });   // tick 1: [1422] recorded
    currentCommand = null;                                 // the command dies
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    currentCommand = 'x';                                  // re-run
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });

    // First tick of run 2 is a first sighting again, so nothing is framed yet.
    expect(state.params.url).toBeUndefined();
  });
});

describe('agent-browser retirement on command exit', () => {
  it('retires the daemon and browser params on command exit', async () => {
    currentCommand = null;
    const params = {
      surfaceType: 'tool',
      command: 'pnpm storybook',
      url: 'http://127.0.0.1:6006/',
      renderMode: 'agent-browser-screencast',
      session: 'dormouse_1_tool-1',
      binaryPath: '/opt/agent-browser',
    };
    const { state } = await run(params, [[]]);
    controllerMocks.closeBrowserSurface.mockClear();

    // The first tick retired the browser during mount; put the browser state
    // back, then let the next poll exercise retirement.
    state.set(params);
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });

    // Its session is closed with its controller, from the params it had.
    expect(controllerMocks.closeBrowserSurface).toHaveBeenCalledExactlyOnceWith('tool-1', expect.objectContaining({
      session: 'dormouse_1_tool-1',
      binaryPath: '/opt/agent-browser',
    }));
    expect(state.params.url).toBeUndefined();
    expect(state.params.session).toBeUndefined();
    expect(state.params.renderMode).toBeUndefined();
  });
});

describe('a preview retarget', () => {
  it('releases the old agent-browser session once and frames the new Tool\'s port under its own render', async () => {
    recordToolAnnounce('tool-1', { port: 6006, name: null, key: null, dehydrate: false });
    const { lath, state, platform } = await run({ surfaceType: 'tool', command: 'x', toolRender: 'agent-browser-screencast', toolPort: 'announced' }, [[tcp(6006)]]);
    state.set({ session: 'dormouse_1_tool-tool-1' });
    expect(state.params).toMatchObject({ url: 'http://127.0.0.1:6006/', renderMode: 'agent-browser-screencast' });
    controllerMocks.closeBrowserSurface.mockClear();

    // The retarget's commit: the browser retires with the old identity, then a
    // new command runs.
    retargetToolLeaf(lath, 'tool-1', { title: 'y', identity: { command: 'y', toolRender: 'iframe', toolPort: 'announced' } });
    currentCommand = 'y';
    runId += 1;
    resetToolAnnounces();
    recordToolAnnounce('tool-1', { port: 7007, name: null, key: null, dehydrate: false });
    platform.getOpenPorts = vi.fn(async () => [tcp(7007)]);
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });

    expect(controllerMocks.closeBrowserSurface).toHaveBeenCalledExactlyOnceWith('tool-1', expect.objectContaining({ session: 'dormouse_1_tool-tool-1' }));
    expect(state.params).toMatchObject({ url: 'http://127.0.0.1:7007/', renderMode: 'iframe' });
    expect(state.params.session).toBeUndefined();
    expect(state.params.launchSession).toBeUndefined();
  });
});

it('does not frame or re-key a different command running in a Tool Session', async () => {
  currentCommand = 'cat untrusted.log';
  recordToolAnnounce('tool-1', { port: 6006, name: null, key: ['spoof'], dehydrate: false });
  const { state, platform } = await run({ surfaceType: 'tool', command: 'x', toolPort: 'auto' }, [[tcp(6006)], [tcp(6006)]]);
  expect(platform.getOpenPorts).not.toHaveBeenCalled();
  expect(state.params.url).toBeUndefined();
  expect(state.params.toolKey).toBeUndefined();
});

it('ignores a scan that finishes after the command has changed', async () => {
  const { lath, state } = toolEngine({ surfaceType: 'tool', command: 'x', toolPort: 'announced' });
  recordToolAnnounce('tool-1', { port: 6006, name: null, key: null, dehydrate: false });
  let resolve!: (ports: OpenPort[]) => void;
  const platform = new FakePtyAdapter();
  platform.getOpenPorts = vi.fn(() => new Promise<OpenPort[]>(r => { resolve = r; }));
  setPlatform(platform);
  function Probe() { useToolServing({ lath, doorsRef: { current: [] } }); return null; }
  await act(async () => { root.render(<Probe />); });
  currentCommand = 'cat other.log';
  await act(async () => { resolve([tcp(6006)]); });
  expect(state.params.url).toBeUndefined();
});

it.each(['iframe', 'agent-browser-screencast', 'playwright-screencast'])('does not turn a broken-off Tool into a %s browser when its scan finishes', async (toolRender) => {
  const { lath, state } = toolEngine({ surfaceType: 'tool', command: 'x', toolPort: 'announced', toolRender });
  recordToolAnnounce('tool-1', { port: 6006, name: null, key: null, dehydrate: false });
  const gate = Promise.withResolvers<OpenPort[]>();
  const platform = new FakePtyAdapter();
  platform.getOpenPorts = vi.fn(() => gate.promise);
  setPlatform(platform);
  function Probe() { useToolServing({ lath, doorsRef: { current: [] } }); return null; }
  await act(async () => root.render(<Probe />));
  // Break keeps the command running in the terminal but releases Tool designation.
  lath.store.setMeta('tool-1', becomeTerminalMeta(lath.getMeta('tool-1')!, null));
  await act(async () => gate.resolve([tcp(6006)]));
  expect(surfaceKindFromParams(state.params)).toBe('terminal');
  expect(state.params.url).toBeUndefined();
  expect(state.params.renderMode).toBeUndefined();
});

it('keeps the destination and browser binding after a Workspace transfer', async () => {
  recordToolAnnounce('tool-1', { port: 6006, name: null, key: null, dehydrate: false });
  const { state, platform } = await run({
    surfaceType: 'tool', command: 'x', toolRender: 'agent-browser-screencast',
    renderMode: 'agent-browser-screencast', session: 'existing-browser',
    url: 'http://127.0.0.1:6006/edited', toolAnnouncedPort: 6006,
  }, [[tcp(6006)], [tcp(6006)]]);
  expect(platform.getOpenPorts).not.toHaveBeenCalled();
  expect(state.params.url).toBe('http://127.0.0.1:6006/edited');
  expect(state.params.session).toBe('existing-browser');
});

it('does not commit an in-flight scan once its Workspace begins transferring', async () => {
  const { lath, state } = toolEngine({ surfaceType: 'tool', command: 'x', toolPort: 'announced' });
  recordToolAnnounce('tool-1', { port: 6006, name: null, key: null, dehydrate: false });
  const gate = Promise.withResolvers<OpenPort[]>();
  const platform = new FakePtyAdapter();
  platform.getOpenPorts = vi.fn(() => gate.promise);
  setPlatform(platform);
  let moving = false;
  const doorsRef = { current: [] };
  function Probe() { useToolServing({ lath, doorsRef, paused: () => moving }); return null; }
  await act(async () => root.render(<Probe />));
  moving = true;
  await act(async () => gate.resolve([tcp(6006)]));
  expect(state.params.url).toBeUndefined();
});

it('rediscovers ports after the same command restarts between polls', async () => {
  const { state, platform } = await run({ surfaceType: 'tool', command: 'x', toolPort: 'auto' }, [[tcp(6006)], [tcp(6006)]]);
  expect(state.params.url).toBe('http://127.0.0.1:6006/');
  runId += 1;
  platform.getOpenPorts = vi.fn(async () => [tcp(6007)]);
  await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
  expect(state.params.url).toBeUndefined();
  await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
  expect(state.params.url).toBeUndefined(); // the new run must settle independently
  await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
  expect(state.params.url).toBe('http://127.0.0.1:6007/');
});

it('keeps a fresh same-chunk announcement emitted before the restart is polled', async () => {
  recordToolAnnounce('tool-1', { port: 6006, name: null, key: null, dehydrate: false });
  const { state, platform } = await run({ surfaceType: 'tool', command: 'x', toolPort: 'announced' }, [[tcp(6006)]]);
  runId += 1;
  recordToolEvents('tool-1', new TerminalProtocolParser().process('\x1b]633;C\x07\x1b]367;serve;{"v":1,"port":6007}\x07').events);
  platform.getOpenPorts = vi.fn(async () => [tcp(6007)]);
  await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS * 2); });
  expect(state.params.url).toBe('http://127.0.0.1:6007/');
});

it('does not inherit another command announcement when the designated command starts', async () => {
  currentCommand = 'cat log';
  recordToolAnnounce('tool-1', { port: 6006, name: null, key: ['spoof'], dehydrate: false });
  const { state } = await run({ surfaceType: 'tool', command: 'x', toolPort: 'announced', toolName: 'named', toolKey: ['named', 'original'] }, [[tcp(6006)]]);
  currentCommand = 'x';
  runId += 1;
  recordToolEvents('tool-1', new TerminalProtocolParser().process('\x1b]633;C\x07').events);
  await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
  expect(state.params.toolKey).toEqual(['named', 'original']);
  expect(state.params.url).toBeUndefined();
});
