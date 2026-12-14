/**
 * @vitest-environment jsdom
 *
 * A Tool is designated for one run of its command (`docs/specs/dor-tool.md` ->
 * Run end), through a mounted Wall: an ended run leaves a plain terminal in
 * place, and a host hold keeps the Tool through its own replacements.
 */
import { act } from 'react';
import { type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SURFACE_CONTROL_METHODS } from 'dor/protocol';
import { Wall } from '../Wall';
import { setPlatform } from '../../lib/platform';
import { FakePtyAdapter } from '../../lib/platform/fake-adapter';
import type { PersistedSession } from '../../lib/session-types';
import * as terminalRegistry from '../../lib/terminal-registry';
import { _resetRunHoldsForTesting, holdForHostInterrupt, releaseRunHold } from '../../lib/tool-run-hold';
import * as toolEditor from '../../lib/tool-editor';
import { recordToolDirty, resetToolDirty } from '../../lib/tool-dirty-store';
import { cfg } from '../../cfg';
import { installBrowserHost, mountWallHarness, registerStubScreen, reportRunning, STUB_CHROME, waitUntil, type WallHarness } from './wall-test-utils';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@xterm/xterm', () => import('../../lib/xterm-test-mock'));
vi.mock('@xterm/addon-fit', () => import('../../lib/xterm-test-mock'));
vi.mock('@xterm/addon-image', () => import('../../lib/xterm-test-mock'));
vi.mock('@xterm/addon-serialize', () => import('../../lib/xterm-test-mock'));
vi.mock('@xterm/addon-unicode-graphemes', () => import('../../lib/xterm-test-mock'));
vi.mock('../TerminalPane', () => ({
  TerminalPane: ({ id }: { id: string }) => <div data-testid="terminal-pane" data-session-id={id} />,
}));

const ID = 'tool';
const COMMAND = 'view /repo/a.md';
const PARAMS = {
  surfaceType: 'tool', command: COMMAND, toolArgv: ['view', '/repo/a.md'], cwd: '/repo', toolName: 'viewer',
  toolScope: 'user', toolRender: 'iframe', toolPort: 'announced', toolKey: ['viewer', '/repo/a.md'], toolTarget: '/repo/a.md',
};

let harness: WallHarness;
let root: Root;
let container: HTMLElement;
let fake: FakePtyAdapter;

beforeEach(() => {
  fake = new FakePtyAdapter();
  setPlatform(fake);
  harness = mountWallHarness();
  ({ root, container } = harness);
});

afterEach(() => {
  harness.dispose();
  terminalRegistry.removeTerminalPaneState(ID);
  _resetRunHoldsForTesting();
  resetToolDirty();
  vi.restoreAllMocks();
});

async function mountTool(params: Record<string, unknown> = PARAMS, title = 'viewer', spawn = true): Promise<void> {
  await act(async () => root.render(<Wall
    initialMode="passthrough"
    restoredLathLayout={{
      version: 1,
      tree: { root: { kind: 'leaf', id: ID } },
      leafMeta: { [ID]: { component: 'tool', tabComponent: 'tool', title, params } },
    }}
  />));
  await harness.flush();
  if (spawn) fake.spawnPty(ID);
}

const events = async (list: Parameters<typeof terminalRegistry.applyTerminalSemanticEvents>[1]) => {
  await act(async () => terminalRegistry.applyTerminalSemanticEvents(ID, list));
  await harness.flush();
};
const finish = () => events([{ type: 'commandFinish', exitCode: 130 }, { type: 'promptStart' }]);
const run = async (line: string) => { await act(async () => reportRunning(ID, line)); await harness.flush(); };

type SavedLeaf = { component: string; title: string; params?: Record<string, unknown> };
async function leaves(): Promise<Record<string, SavedLeaf>> {
  await act(async () => window.dispatchEvent(new Event('pagehide')));
  await harness.flush();
  return (fake.getState() as PersistedSession & { lathLayout: { leafMeta: Record<string, SavedLeaf> } }).lathLayout.leafMeta;
}
const leaf = async (): Promise<SavedLeaf> => (await leaves())[ID];

describe('Run end', () => {
  it('turns a Tool whose designated run ended into a plain terminal in place', async () => {
    await mountTool();
    await run(COMMAND);
    expect((await leaf()).component).toBe('tool');
    await finish();
    const after = await leaf();
    expect(after).toMatchObject({ component: 'terminal', title: '<unnamed>' });
    expect(after.params).toBeUndefined();
    // The same Session carries on.
    expect(terminalRegistry.getTerminalPaneState(ID).lastCommand?.rawCommandLine).toBe(COMMAND);
  });

  it('keeps a user rename through the end, and drops a preview mark with the Tool', async () => {
    await mountTool({ ...PARAMS, toolPreview: true }, 'notes');
    act(() => { terminalRegistry.setTerminalUserTitle(ID, 'notes'); });
    await run(COMMAND);
    await finish();
    const after = await leaf();
    expect(after).toMatchObject({ component: 'terminal', title: 'notes' });
    expect(after.params).toBeUndefined();
  });

  it('ends a run whose shell-reported line the parser collapsed', async () => {
    const command = "view '/repo/3.05 PM  a.md'";
    await mountTool({ ...PARAMS, command });
    // What `sanitizeCommandLine` keeps of the line the shell reports.
    await run("view '/repo/3.05 PM a.md'");
    await finish();
    expect((await leaf()).component).toBe('terminal');
  });

  const CMD = 'C:\\Windows\\System32\\cmd.exe';
  it.each([
    ['approved', () => {
      terminalRegistry.setPendingShellOpts(ID, { shell: CMD });
      terminalRegistry.getOrCreateTerminal(ID);
      void terminalRegistry.launchAtPrompt(ID, COMMAND, { seed: true });
    }],
    ['restored', () => terminalRegistry.restoreTerminal(ID, { shell: CMD, command: COMMAND })],
    ['rehydrated', () => {
      terminalRegistry.createReapedTerminal(ID, { shell: CMD });
      terminalRegistry.rehydrateTerminal(ID, { shell: CMD, cwd: '/repo', command: COMMAND });
    }],
  ])('keeps a Tool %s into cmd through the prompt its line waits for, running it from the write', async (_, launch) => {
    await mountTool(PARAMS, 'viewer', false);
    const mint = fake.mintToolLaunch.bind(fake);
    let release!: () => void;
    vi.spyOn(fake, 'mintToolLaunch').mockImplementation((...args) => new Promise(resolve => { release = () => resolve(mint(...args)); }));
    const typed: string[] = [];
    fake.setInputHandler(ID, data => typed.push(data));
    try {
      act(launch);
      act(() => fake.sendOutput(ID, 'Microsoft Windows\r\n\r\nC:\\repo>'));
      await waitUntil(() => release !== undefined);
      expect((await leaf()).component).toBe('tool');
      await act(async () => release());
      await waitUntil(() => typed.length > 0);
      expect([(await leaf()).component, terminalRegistry.getTerminalPaneState(ID).currentCommand?.rawCommandLine]).toEqual(['tool', COMMAND]);
    } finally {
      terminalRegistry.disposeSession(ID);
    }
  });

  it.each([
    ['restored', () => terminalRegistry.restoreTerminal(ID, { command: COMMAND })],
    ['rehydrated', () => {
      terminalRegistry.createReapedTerminal(ID, {});
      terminalRegistry.rehydrateTerminal(ID, { cwd: '/repo', command: COMMAND });
    }],
  ])('ends a Tool %s into a shell that exits before its line is written', async (_, launch) => {
    await mountTool(PARAMS, 'viewer', false);
    try {
      act(launch);
      expect((await leaf()).component).toBe('tool');
      act(() => fake.killPty(ID));
      expect((await leaf()).component).toBe('terminal');
    } finally {
      terminalRegistry.disposeSession(ID);
    }
  });

  it.each([
    ['restored', () => terminalRegistry.restoreTerminal(ID, { command: COMMAND })],
    ['rehydrated', () => {
      terminalRegistry.createReapedTerminal(ID, {});
      terminalRegistry.rehydrateTerminal(ID, { cwd: '/repo', command: COMMAND });
    }],
  ])('ends a Tool %s whose line is never written at the next command its shell finishes', async (_, launch) => {
    await mountTool(PARAMS, 'viewer', false);
    const mint = vi.spyOn(fake, 'mintToolLaunch').mockResolvedValue(null);
    try {
      act(launch);
      await events([{ type: 'promptStart' }, { type: 'promptEnd' }]);
      await waitUntil(() => mint.mock.calls.length > 0);
      await harness.flush();
      expect((await leaf()).component).toBe('tool');
      await run('ls');
      await finish();
      expect((await leaf()).component).toBe('terminal');
    } finally {
      terminalRegistry.disposeSession(ID);
    }
  });

  it('ends nothing before the first designated run: a takeover still at the dor line', async () => {
    await mountTool();
    await run('dor open a.md');
    await finish();
    expect((await leaf()).component).toBe('tool');
  });

  it('ends a run that starts and finishes in one chunk, a failed boot', async () => {
    await mountTool();
    await events([
      { type: 'commandLine', commandLine: COMMAND },
      { type: 'commandStart', source: 'osc633_boundaries' },
      { type: 'commandFinish', exitCode: 127 },
      { type: 'promptStart' },
    ]);
    expect((await leaf()).component).toBe('terminal');
  });

  it('keeps the Tool through a host replacement, then ends the successor run like any other', async () => {
    await mountTool();
    await run(COMMAND);
    holdForHostInterrupt(ID);
    await finish();
    expect((await leaf()).component).toBe('tool');
    await run(COMMAND);
    expect((await leaf()).component).toBe('tool');
    await finish();
    expect((await leaf()).component).toBe('terminal');
  });

  it('silences the interrupted run as it holds it', async () => {
    await mountTool();
    await run(COMMAND);
    const silenced = vi.spyOn(fake, 'alertSilenceRun');
    holdForHostInterrupt(ID);
    expect(silenced).toHaveBeenCalledWith(ID);
  });

  it('refuses its own pane a keyed invocation mid-replacement, ending only if the host then gives up', async () => {
    const storybook = { surfaceType: 'tool', command: 'pnpm storybook', cwd: '/repo', toolName: 'storybook', toolKey: ['storybook', '/repo'], toolRender: 'iframe', toolPort: 'announced' };
    Object.assign(fake, { toolControl: vi.fn(async () => ({
      status: 'ok', projectRoot: '/repo', path: '/repo/dormouse.yml', name: 'storybook', run: 'pnpm storybook', render: 'iframe', port: 'announced', key: ['/repo'], warnings: [],
    })) });
    await mountTool(storybook);
    act(() => terminalRegistry.seedTerminalManualCwd(ID, '/repo'));
    await run('pnpm storybook');
    holdForHostInterrupt(ID);
    await finish();
    // Typed into the pane before the host's retype: `dor` is what its shell runs.
    await run('dor tool storybook');
    const respond = vi.fn();
    await act(async () => window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
      method: SURFACE_CONTROL_METHODS.tool, surfaceId: ID, params: { name: 'storybook', cwd: '/repo' }, signal: new AbortController().signal, respond,
    } })));
    await vi.waitFor(() => expect(respond).toHaveBeenCalled());
    expect(respond.mock.calls[0][0]).toMatchObject({ ok: false, error: expect.stringContaining("is this tool's own pane") });
    expect((await leaf()).component).toBe('tool');
    // The host's retype, queued behind `dor`, would run next: still a Tool.
    await finish();
    expect((await leaf()).component).toBe('tool');
    // No successor came: the host gives up, and the run has ended.
    await act(async () => releaseRunHold(ID));
    await harness.flush();
    expect((await leaf()).component).toBe('terminal');
  });

  it('ends the Tool at a command the user typed behind a replacement the host then gave up on', async () => {
    await mountTool();
    await run(COMMAND);
    holdForHostInterrupt(ID);
    await finish();
    // Typed into the pane, so the host skips its retype (docs/specs/dor-tool.md -> Preview slot).
    await run('ls');
    await act(async () => releaseRunHold(ID));
    await harness.flush();
    expect((await leaf()).component).toBe('tool');
    await finish();
    expect((await leaf()).component).toBe('terminal');
  });

  it('ends the run once the host gives up on a successor', async () => {
    await mountTool();
    await run(COMMAND);
    holdForHostInterrupt(ID);
    await finish();
    expect((await leaf()).component).toBe('tool');
    await act(async () => releaseRunHold(ID));
    await harness.flush();
    expect((await leaf()).component).toBe('terminal');
  });
});

describe('Break', () => {
  const SERVING = { ...PARAMS, url: 'http://127.0.0.1:6006/?path=/story/a', renderMode: 'iframe' };
  const confirmTitle = () => Array.from(document.body.querySelectorAll('h2')).find(h => h.textContent === 'Confirm break') ?? null;
  const press = async (key: string) => { await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); }); await harness.flush(); };
  /** Opens the Tool's context from its header, which has no Break of its own, and presses `b` there, in the switch list while it serves. */
  const askBreak = async () => {
    const header = container.querySelector<HTMLElement>(`[data-pane-header-for="${ID}"]`)!;
    expect(header.querySelector('[aria-label="Break"]')).toBeNull();
    await act(async () => { header.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
    await harness.flush();
    const context = document.querySelector<HTMLElement>('[data-terminal-context]');
    // Down and up: a context's keys act on release.
    const press = async (target: Element, key: string) => { await act(async () => { for (const type of ['keydown', 'keyup']) target.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true })); }); await harness.flush(); };
    if (context!.querySelector('[data-context-display]')) await press(context!, 'i');
    expect(context!.querySelector('[aria-label="Break this Tool apart"]')).not.toBeNull();
    await press(context!.querySelector('[role="dialog"]') ?? context!, 'b');
  };
  /** Break, then type the confirmation's letter. */
  const confirmBreak = async () => {
    await askBreak();
    expect(confirmTitle()).not.toBeNull();
    await press('q');
  };
  let pinned: string | null;
  beforeEach(() => { pinned = cfg.killConfirm.char; cfg.killConfirm.char = 'q'; });
  afterEach(() => { cfg.killConfirm.char = pinned; });

  it('splits a serving Tool into its plain terminal, still running, and an ordinary browser pane on its page', async () => {
    // Running before the Wall mounts, so serving keeps the page it framed.
    act(() => reportRunning(ID, COMMAND));
    await mountTool(SERVING);
    await askBreak();
    expect(confirmTitle()?.parentElement?.textContent).toContain('its page opens in a browser pane beside it');
    // Nothing breaks until the letter.
    expect((await leaf()).component).toBe('tool');
    await press('q');
    const saved = await leaves();
    expect(saved[ID].component).toBe('terminal');
    expect(terminalRegistry.getTerminalPaneState(ID).currentCommand?.rawCommandLine).toBe(COMMAND);
    const pages = Object.entries(saved).filter(([id]) => id !== ID);
    expect(pages).toHaveLength(1);
    expect(pages[0][1]).toMatchObject({ component: 'browser', params: { surfaceType: 'browser', renderMode: 'iframe', url: SERVING.url } });
  });

  it.each([
    ['the http(s) page on screen', 'http://127.0.0.1:6006/?path=/story/b', 'http://127.0.0.1:6006/?path=/story/b'],
    ["the Tool's own URL behind an error page", 'chrome-error://chromewebdata/', SERVING.url],
  ])('reopens %s', async (_, onScreen, expected) => {
    act(() => reportRunning(ID, COMMAND));
    await mountTool(SERVING);
    const screen = registerStubScreen(ID, { chrome: { ...STUB_CHROME, url: onScreen } });
    try {
      await confirmBreak();
      const pages = Object.entries(await leaves()).filter(([id]) => id !== ID);
      expect(pages[0]?.[1].params).toMatchObject({ url: expected });
    } finally {
      screen.dispose();
    }
  });

  it('reopens a provider page with no directory of its own, whatever the terminal reports', async () => {
    const host = installBrowserHost({ launch: async () => ({ ok: true, session: 'broken-out', stream: 1 }) });
    fake = host.platform;
    act(() => reportRunning(ID, COMMAND));
    await mountTool({ ...SERVING, renderMode: 'agent-browser-screencast', toolRender: 'agent-browser-screencast' });
    await events([{ type: 'cwd', cwd: { path: '/reported', pathKind: 'posix', isRemote: false, source: 'osc7', updatedAt: 1 } }]);
    await confirmBreak();
    const pages = Object.entries(await leaves()).filter(([id]) => id !== ID);
    expect(pages[0]?.[1]).toMatchObject({ component: 'browser', params: { renderMode: 'agent-browser-screencast' } });
    expect(pages[0]?.[1].params).not.toHaveProperty('cwd');
    // The Tool's own browser launched first, in its project.
    await waitUntil(() => host.requests('launch').length === 2);
    expect(host.requests('launch')[0].binding.cwd).toBe('/repo');
    expect(host.requests('launch')[1].binding).not.toHaveProperty('cwd');
  });

  it('asks first, and Escape changes nothing', async () => {
    act(() => reportRunning(ID, COMMAND));
    await mountTool(SERVING);
    await askBreak();
    expect(confirmTitle()).not.toBeNull();
    await press('Escape');
    const saved = await leaves();
    expect(Object.keys(saved)).toEqual([ID]);
    expect(saved[ID].component).toBe('tool');
  });

  it('breaks a Tool not serving into its terminal alone, saying so as it asks', async () => {
    await mountTool();
    await run(COMMAND);
    await askBreak();
    expect(confirmTitle()?.parentElement?.textContent).toContain('It cannot become a Tool again.');
    expect(confirmTitle()?.parentElement?.textContent).not.toContain('browser pane');
    await press('q');
    const saved = await leaves();
    expect(Object.keys(saved)).toEqual([ID]);
    expect(saved[ID].component).toBe('terminal');
  });

  it('asks a dirty Tool first, and a Cancel changes nothing', async () => {
    // Running before the Wall mounts, so serving keeps the page it framed.
    act(() => reportRunning(ID, COMMAND));
    await mountTool(SERVING);
    act(() => recordToolDirty(ID, true));
    const asked = vi.spyOn(toolEditor, 'confirmToolEditorsClose').mockResolvedValue(false);
    await confirmBreak();
    expect(asked).toHaveBeenCalledWith([ID]);
    const saved = await leaves();
    expect(Object.keys(saved)).toEqual([ID]);
    expect(saved[ID].component).toBe('tool');
  });

  it('offers no Break while approval is pending', async () => {
    await mountTool({ ...PARAMS, toolPending: { name: 'viewer', run: COMMAND, path: '/repo/dormouse.yml', projectRoot: '/repo', minimized: false, upstreamUrl: null } });
    await act(async () => { container.querySelector(`[data-pane-header-for="${ID}"]`)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
    await harness.flush();
    expect(document.querySelector('[aria-label="Break this Tool apart"], [aria-label="Break"]')).toBeNull();
  });
});
