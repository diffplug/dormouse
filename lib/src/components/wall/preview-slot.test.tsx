/**
 * @vitest-environment jsdom
 *
 * The Workspace preview slot through a mounted Wall (`docs/specs/dor-tool.md`
 * -> Preview slot): `dor open --preview` creates, retargets, and supersedes the
 * slot; `dor open`, unsaved state, and a header double-click pin it.
 */
import { act, useEffect } from 'react';
import { type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SURFACE_CONTROL_METHODS } from 'dor/protocol';
import { Wall } from '../Wall';
import * as browserController from './agent-browser-surface-controller';
import { setPlatform } from '../../lib/platform';
import { FakePtyAdapter } from '../../lib/platform/fake-adapter';
import type { PersistedSession } from '../../lib/session-types';
import type { MintedLaunch, ToolControlResult, ToolHostRequest } from '../../lib/platform/tool-types';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createToolHost } from '../../host/tool-host';
import * as terminalRegistry from '../../lib/terminal-registry';
import * as terminalStateStore from '../../lib/terminal-state-store';
import { recordToolDirty, resetToolDirty } from '../../lib/tool-dirty-store';
import { pendingShellOpts, registry, type TerminalEntry } from '../../lib/terminal-store';
import { doubleClick, mountWallHarness, reportRunning, waitUntil, type WallHarness } from './wall-test-utils';
import { clearExternalLinkConfirmation, getExternalLinkConfirmationSnapshot } from '../../lib/external-link-confirmation';
import { NAVIGATION_CANCELLED_ERROR } from 'dor/commands/types';
import { quotePosixArg, shellCommandKind } from 'dor/commands/shell-quote';
import { PLATFORM_STRING } from '../../lib/platform';
import { activateTerminalLink } from '../../lib/terminal-link-activation';
import { applyLiveToolEvents } from '../../lib/tool-events';
import { openSequence } from '@dor-tools/api/osc';
import { parseToolLaunchLine, toolLaunchLine } from '../../lib/tool-launch-line';
import { parseReplay } from '../../lib/platform/replay-parse';
import type { LathNode } from '../../lib/lath/model';
import { getToolAnnounce, recordToolAnnounce, resetToolAnnounces } from '../../lib/tool-announce-store';
import * as toolReapStore from '../../lib/tool-reap-store';
import { isToolStopping } from '../../lib/tool-reap-store';
import { PREVIEW_READY_FALLBACK_MS, resetPreviewTransitions } from '../../lib/preview-transition-store';
import { PREVIEW_INTERRUPT_GRACE_MS, PREVIEW_OUTPUT_QUIET_MS, PROMPT_RETURN_TIMEOUT_MS } from './use-dor-control';
import { setDevServerResolution } from './agent-browser-ports';
import * as auxTerminals from '../../lib/aux-terminal';
import { decideEditorClose, getEditorClosePrompt } from '../../lib/tool-editor';
import { setWorkspaceTransferPending } from '../../lib/window-session-aggregator';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../TerminalPane', () => ({
  TerminalPane: ({ id, isFocused }: { id: string; isFocused?: boolean }) => {
    useEffect(() => paneMounted(id), [id]);
    return <div data-testid="terminal-pane" data-session-id={id} data-focused={isFocused ? 'true' : 'false'} />;
  },
}));

/** Whether a pane the Wall mounts waits for its test to start its shell. */
let heldPanes = false;
/** A mounted pane's shell reaches its prompt, unless held or already started. */
function paneMounted(id: string): void {
  if (!heldPanes && !sessions.has(id)) shell(id, null);
}

let harness: WallHarness;
let container: HTMLDivElement;
let root: Root;
let fake: FakePtyAdapter;
/** Every Session a test touched, released afterwards. */
const sessions = new Set<string>();
const WORKSPACE = 'workspace:1';
/** Cancels every request a test left waiting on the shared launch queue. */
let requests: AbortController;
/** Input each Session received, in order. */
let typed: Record<string, string[]>;

beforeEach(() => {
  fake = new FakePtyAdapter();
  setPlatform(fake);
  harness = mountWallHarness();
  ({ container, root } = harness);
  requests = new AbortController();
  typed = {};
  heldPanes = false;
});

afterEach(async () => {
  await act(async () => { requests.abort(); await new Promise(resolve => setTimeout(resolve, 125)); });
  harness.dispose();
  clearExternalLinkConfirmation();
  for (const id of sessions) {
    fake.clearInputHandler(id);
    pendingShellOpts.delete(id);
    terminalRegistry.removeTerminalPaneState(id);
    registry.delete(id);
  }
  sessions.clear();
  resetToolDirty();
  resetToolAnnounces();
  resetPreviewTransitions();
  vi.restoreAllMocks();
});

const flush = (): Promise<void> => harness.flush();

const returnToPrompt = (id: string): void => terminalRegistry.applyTerminalSemanticEvents(id, [
  { type: 'commandFinish', exitCode: 130 }, { type: 'promptStart' },
]);

const ZSH = '/bin/zsh';
const CMD = 'C:\\Windows\\System32\\cmd.exe';

type ShellOptions = { holdInterrupt?: boolean; holdStart?: boolean };

/** A shell: zsh, integrated, in `/repo` and at its prompt unless running
 *  `line`; or cmd, which reports nothing. Its host reports starting `program`,
 *  else nothing, and its launches type bare. Ctrl+C returns it to its prompt
 *  unless `holdInterrupt`, and a typed line starts running unless `holdStart`. */
function shell(id: string, line: string | null, options: ShellOptions = {}, program?: string): void {
  sessions.add(id);
  typed[id] = [];
  fake.spawnPty(id, program ? { shell: program } : undefined);
  // The registry entry the mocked `TerminalPane` would make.
  registry.set(id, {
    shellKind: shellCommandKind(program ?? ZSH, PLATFORM_STRING), cleanup: () => {},
    terminal: { cols: 80, rows: 24, focus() {}, blur() {}, dispose() {}, write() {} }, element: document.createElement('div'),
    fit: { proposeDimensions: () => undefined },
  } as unknown as TerminalEntry);
  if (program !== CMD) {
    terminalRegistry.seedTerminalManualCwd(id, '/repo');
    if (line) reportRunning(id, line);
    else terminalRegistry.applyTerminalSemanticEvents(id, [{ type: 'promptStart' }]);
  }
  fake.setInputHandler(id, data => {
    typed[id].push(data);
    if (data === '\x03') {
      if (!options.holdInterrupt && terminalRegistry.getTerminalPaneState(id).currentCommand) returnToPrompt(id);
    } else if (data.endsWith('\r') && !options.holdStart) {
      reportRunning(id, data.slice(0, -1));
    }
  });
}

/** The user host's answer for `dor open [--tool other] <file>`; `other`
 *  declares no key. */
function openLookup(file: string, tool = 'viewer') {
  const target = file.startsWith('/') ? file : `/repo/${file}`;
  return {
    status: 'ok' as const, scope: 'user' as const, projectRoot: '/repo', path: '/config/dormouse.yml', name: tool,
    run: [tool === 'viewer' ? 'view' : tool, target], key: tool === 'viewer' ? [target] : null, render: 'iframe' as const,
    port: 'announced' as const, warnings: [], target,
  };
}

function installHost() {
  const toolControl = vi.fn(async (request: { op: string; target?: string; tool?: string; name?: string; args?: string[] }): Promise<ToolControlResult> =>
    request.op === 'open'
      ? openLookup(request.target!, request.tool)
      // A named lookup of the same `$TARGET` Tool: the same answer.
      : openLookup(request.args![0], request.name));
  Object.assign(fake, { toolControl });
  return toolControl;
}

/** Tool params as an `open` of `file` leaves them, marked unless `pinned`. */
function viewerParams(file: string, extra: Record<string, unknown> = {}) {
  const target = `/repo/${file}`;
  return {
    surfaceType: 'tool', command: `view ${target}`, toolArgv: ['view', target], cwd: '/repo', toolName: 'viewer',
    toolScope: 'user', toolRender: 'iframe', toolPort: 'announced', toolKey: ['viewer', target], toolTarget: target,
    toolOrigin: { file: '/config/dormouse.yml' }, toolPreview: true, ...extra,
  };
}

type Leaf = { id: string; params?: Record<string, unknown>; title?: string };

/** A Wall of a plain terminal `surface:a` beside the given Tool leaves. */
async function mountWall(leaves: Leaf[], options: { doors?: Leaf[]; mode?: 'command' | 'passthrough'; workspaceId?: string } = {}) {
  const ids = ['surface:a', ...leaves.map(leaf => leaf.id)];
  await act(async () => root.render(<Wall
    workspaceId={options.workspaceId}
    initialMode={options.mode ?? 'passthrough'}
    restoredLathLayout={{
      version: 1,
      tree: { root: ids.length === 1 ? { kind: 'leaf', id: 'surface:a' }
        : { kind: 'split', dir: 'row', children: ids.map(id => ({ node: { kind: 'leaf', id }, weight: 1 / ids.length })) } },
      leafMeta: Object.fromEntries([
        ['surface:a', { component: 'terminal', tabComponent: 'terminal', title: 'shell' }],
        ...leaves.map(leaf => [leaf.id, { component: 'tool', tabComponent: 'tool', title: leaf.title ?? 'viewer', params: leaf.params }]),
      ]),
    }}
    initialDoors={(options.doors ?? []).map(door => ({ id: door.id, title: 'viewer', component: 'tool', tabComponent: 'tool', params: door.params }))}
  />));
  await flush();
}

/** The common prelude: the host installed, and `surface:a` running `caller`
 *  beside a marked `surface:slot` running a.md's viewer — a pane unless `minimized`. */
async function mountSlot(options: { caller?: string; slot?: ShellOptions; program?: string; title?: string; minimized?: boolean; mode?: 'command' | 'passthrough'; workspaceId?: string } = {}) {
  const toolControl = installHost();
  const slot = { id: 'surface:slot', params: viewerParams('a.md'), title: options.title };
  await mountWall(options.minimized ? [] : [slot], { doors: options.minimized ? [slot] : [], mode: options.mode, workspaceId: options.workspaceId });
  shell('surface:a', options.caller ?? null);
  shell('surface:slot', 'view /repo/a.md', options.slot, options.program);
  return toolControl;
}

type ToolResult = { status: string; surfaceId: string; command: string; minimized: boolean };

/** A dialog button by its label, without its `[Esc]` / `[1]` key hint. */
const dialogButton = (label: string) => [...document.body.querySelectorAll('button')].find(button => button.textContent?.replace(/\[[^\]]*\]/g, '').trim() === label)!;

/** Dispatch one control request from `caller`; its `respond` mock. */
function dispatch(method: string, params: Record<string, unknown>, caller = 'surface:a', origin: { terminalLink?: true } = {}) {
  const respond = vi.fn();
  window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
    requestId: crypto.randomUUID(), method, surfaceId: caller, params, signal: requests.signal, respond, ...origin,
  } }));
  return respond;
}

const dispatchTool = (params: Record<string, unknown>, caller = 'surface:a') =>
  dispatch(SURFACE_CONTROL_METHODS.tool, { cwd: '/repo', ...params }, caller);

/** Dispatch one `surface.tool` request; its `respond` mock. */
async function request(params: Record<string, unknown>, caller = 'surface:a') {
  let respond!: ReturnType<typeof vi.fn>;
  await act(async () => { respond = dispatchTool(params, caller); });
  return respond;
}

async function answer(respond: ReturnType<typeof vi.fn>): Promise<ToolResult> {
  await waitUntil(() => respond.mock.calls.length > 0);
  const response = respond.mock.calls[0][0];
  expect(response, JSON.stringify(response)).toMatchObject({ ok: true });
  return response.result as ToolResult;
}

/** A visible leaf's stored title, read through a save. */
async function titleOf(id: string): Promise<string | undefined> {
  return ((await saved()).lathLayout.leafMeta[id] as { title?: string } | undefined)?.title;
}

/** The params the store holds for a leaf or Door, read through a save. */
async function saved(): Promise<PersistedSession & { lathLayout: { tree: { root: LathNode }; leafMeta: Record<string, { params?: Record<string, unknown> }> } }> {
  await act(async () => window.dispatchEvent(new Event('pagehide')));
  await flush();
  return fake.getState() as never;
}

async function paramsOf(id: string): Promise<Record<string, unknown> | undefined> {
  const state = await saved();
  return state.lathLayout.leafMeta[id]?.params ?? state.doors?.find(door => door.id === id)?.params;
}

/** Visible leaves in tree order. */
async function leafOrder(): Promise<string[]> {
  const ids: string[] = [];
  const walk = (node: LathNode) => { if (node.kind === 'leaf') ids.push(node.id); else node.children.forEach(child => walk(child.node)); };
  walk((await saved()).lathLayout.tree.root);
  return ids;
}

/** Wait for the slot to show `target`. */
async function untilTarget(target: string): Promise<void> {
  for (let tries = 0; tries < 100; tries++) {
    if ((await paramsOf('surface:slot'))?.toolTarget === target) return;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  }
  expect((await paramsOf('surface:slot'))?.toolTarget).toBe(target);
}

/** `id`'s run serves at `port`; what its first page load was handed. */
async function handed(id: string, port: number): Promise<unknown> {
  const frame = () => Array.from(container.querySelectorAll<HTMLIFrameElement>(`[data-lath-leaf="${id}"] iframe`)).at(-1);
  // A Surface the Wall created has no PTY in the fake's own table.
  vi.spyOn(fake, 'getOpenPorts').mockImplementation(async scanned => scanned === id ? [{ protocol: 'tcp', family: 'IPv4', address: '127.0.0.1', port, pid: 1 }] : []);
  act(() => recordToolAnnounce(id, { port, path: '/view', name: null, dehydrate: false }));
  await waitUntil(() => frame()?.src.includes(`:${port}/`) ?? false);
  const value = new URL(frame()!.src).searchParams.get('rehydrate');
  return value === null ? null : JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
}

async function listRow(id: string) {
  let respond!: ReturnType<typeof vi.fn>;
  await act(async () => { respond = dispatch(SURFACE_CONTROL_METHODS.list, {}); });
  return (respond.mock.calls[0][0].result.surfaces as Array<{ id: string; focused: boolean; preview?: boolean }>).find(row => row.id === id);
}

/** Double-click the empty area of the slot's Pane header, as a user keeps it. */
const keepByHeader = () => doubleClick(container.querySelector('[data-lath-leaf="surface:slot"] .lath-leaf-header .cursor-grab')!);

const focusOf = (id: string) => container.querySelector(`[data-session-id="${id}"]`)?.getAttribute('data-focused') ?? null;
const leafCount = () => container.querySelectorAll('[data-lath-leaf]').length;
/** The one visible leaf a test created, beside `surface:a` and `surface:slot`. */
const newLeaf = () => Array.from(container.querySelectorAll('[data-lath-leaf]'), leaf => leaf.getAttribute('data-lath-leaf')!)
  .find(id => id !== 'surface:a' && id !== 'surface:slot')!;

/** cmd's prompt `C:\repo>` returns in `id`. */
const prompt = (id: string) => act(() => terminalStateStore.recordTerminalOutput(id, '\r\nC:\\repo>'));

/** A created Tool's shell, once its launch is typed, reports `command` running. */
const startTool = (id: string, command: string): Promise<void> =>
  waitUntil(() => terminalRegistry.getTerminalPaneState(id).currentCommand?.rawCommandLine === command);

describe('dor open --preview', () => {
  it('creates a missing slot as a focus-neutral split, never taking over a caller that would qualify', async () => {
    installHost();
    await mountWall([]);
    shell('surface:a', 'dor open --preview a.md');
    const result = await answer(await request({ file: 'a.md', preview: true }));
    expect(result.status).toBe('created');
    expect(result.surfaceId).not.toBe('surface:a');
    expect(leafCount()).toBe(2);
    expect(focusOf('surface:a')).toBe('true');
    await startTool(result.surfaceId, result.command);
    expect(await listRow(result.surfaceId)).toMatchObject({ preview: true });
    expect(await listRow('surface:a')).not.toHaveProperty('preview');
    const state = await saved();
    expect(state.lathLayout.leafMeta[result.surfaceId].params).toMatchObject({ toolPreview: true, toolTarget: '/repo/a.md' });
    expect(state.panes.find(pane => pane.id === result.surfaceId)?.tool).toMatchObject({ preview: true, target: '/repo/a.md', launch: { cwd: '/repo' } });
    // A commanded pane, so its close asks and leaves a reopen record.
    expect(pendingShellOpts.get(result.surfaceId)).toMatchObject({ untouched: false, cwd: '/repo' });
  });

  it('retargets the slot in place, keeping its Session, id, and a default title up to date', async () => {
    await mountSlot();
    // The interrupt is the host's own: its exit is silenced before the Ctrl+C.
    const silencedAt: number[] = [];
    vi.spyOn(fake, 'alertSilenceRun').mockImplementation(id => { if (id === 'surface:slot') silencedAt.push(typed['surface:slot'].length); });
    // Asked from another directory, the slot's shell still runs it where it is.
    const result = await answer(await request({ file: 'b.md', preview: true, cwd: '/repo/docs' }));
    expect(silencedAt).toEqual([0]);
    expect(result).toMatchObject({ status: 'retargeted', surfaceId: 'surface:slot', command: 'view /repo/b.md', cwd: '/repo', minimized: false });
    expect(typed['surface:slot']).toEqual(['\x03', 'view /repo/b.md\r']);
    expect(typed['surface:a']).toEqual([]);
    expect(leafCount()).toBe(2);
    expect(focusOf('surface:a')).toBe('true');
    await waitUntil(() => terminalRegistry.getTerminalPaneState('surface:slot').currentCommand?.rawCommandLine === 'view /repo/b.md');
    expect(await paramsOf('surface:slot')).toMatchObject({
      command: 'view /repo/b.md', toolArgv: ['view', '/repo/b.md'], toolKey: ['viewer', '/repo/b.md'],
      toolTarget: '/repo/b.md', toolPreview: true, cwd: '/repo', toolLaunch: { cwd: '/repo/docs' },
    });
    expect(await listRow('surface:slot')).toBeDefined();
  });

  it('reattaches a minimized slot without focus when it is retargeted', async () => {
    await mountSlot({ minimized: true });
    expect(await answer(await request({ file: 'b.md', preview: true }))).toMatchObject({ status: 'retargeted', surfaceId: 'surface:slot', minimized: false });
    expect(container.querySelector('[data-door-id="surface:slot"]')).toBeNull();
    expect(container.querySelector('[data-lath-leaf="surface:slot"]')).not.toBeNull();
    expect(focusOf('surface:a')).toBe('true');
  });

  it('reports a superseded preview against the slot as it stands, still minimized', async () => {
    await mountSlot({ minimized: true, slot: { holdInterrupt: true } });
    const first = await request({ file: 'b.md', preview: true });
    await waitUntil(() => typed['surface:slot'].length === 1);
    const second = await request({ file: 'c.md', preview: true });
    expect(await answer(first)).toMatchObject({ status: 'superseded', surfaceId: 'surface:slot', minimized: true, command: 'view /repo/a.md' });
    await waitUntil(() => typed['surface:slot'].length === 2);
    act(() => returnToPrompt('surface:slot'));
    expect(await answer(second)).toMatchObject({ status: 'retargeted', minimized: false });
  });

  it('carries a selection on the minimized slot onto its pane', async () => {
    await mountSlot({ minimized: true, mode: 'command' });
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    expect(await listRow('surface:a')).toMatchObject({ focused: false });
    expect(await answer(await request({ file: 'b.md', preview: true }))).toMatchObject({ status: 'retargeted', minimized: false });
    expect(await listRow('surface:slot')).toMatchObject({ focused: true });
  });

  it('never leaves a new slot minimized beside a minimized caller', async () => {
    installHost();
    await mountWall([], { doors: [{ id: 'viewer', params: viewerParams('a.md', { toolPreview: undefined }) }] });
    shell('surface:a', null);
    shell('viewer', 'view /repo/a.md');
    const result = await answer(await request({ file: 'b.md', preview: true }, 'viewer'));
    expect(result).toMatchObject({ status: 'created', minimized: false });
    expect(container.querySelector(`[data-door-id="${result.surfaceId}"]`)).toBeNull();
    expect(container.querySelector(`[data-lath-leaf="${result.surfaceId}"]`)).not.toBeNull();
    expect(container.querySelector('[data-door-id="viewer"]')).not.toBeNull();
    expect(focusOf('surface:a')).toBe('true');
    await startTool(result.surfaceId, result.command);
  });

  it.each([{ fresh: true }, { minimized: true }, {}])('refuses a preview that is not one file or named Tool in the slot: %j', async (extra) => {
    const toolControl = installHost();
    await mountWall([]);
    const params = Object.keys(extra).length ? { file: 'a.md', preview: true, ...extra } : { command: ['view', 'a.md'], preview: true };
    expect((await request(params)).mock.calls[0][0]).toEqual({ ok: false, error: 'preview takes one file or named Tool, without fresh or minimized' });
    expect(toolControl).not.toHaveBeenCalled();
  });

  it.each([
    [{ file: 'a.md', slot: 'k' }, 'slot requires preview'],
    [{ file: 'a.md', preview: true, slot: '' }, 'a preview slot is 1 to 256 bytes with no control character'],
    [{ file: 'a.md', preview: true, slot: 'k\x07' }, 'a preview slot is 1 to 256 bytes with no control character'],
    [{ file: 'a.md', preview: true, slot: 'k'.repeat(257) }, 'a preview slot is 1 to 256 bytes with no control character'],
    [{ file: 'a.md', preview: true, slot: 7 }, 'a preview slot is 1 to 256 bytes with no control character'],
  ])('refuses a slot key without a preview, or one past its bounds: %j', async (params, error) => {
    const toolControl = installHost();
    await mountWall([]);
    expect((await request(params)).mock.calls[0][0]).toEqual({ ok: false, error });
    expect(toolControl).not.toHaveBeenCalled();
  });

  it('leaves the slot running when it already shows the file', async () => {
    await mountSlot();
    expect(await answer(await request({ file: 'a.md', preview: true }))).toMatchObject({ status: 'existing', surfaceId: 'surface:slot' });
    expect(typed['surface:slot']).toEqual([]);
  });

  it('ends a slot whose command exited: a plain terminal, so the next preview opens a new slot', async () => {
    await mountSlot();
    act(() => returnToPrompt('surface:slot'));
    await flush();
    // docs/specs/dor-tool.md -> Run end: the mark went with the Tool.
    expect(await paramsOf('surface:slot')).toBeUndefined();
    expect(await listRow('surface:slot')).not.toHaveProperty('preview');
    const result = await answer(await request({ file: 'a.md', preview: true }));
    expect(result).toMatchObject({ status: 'created', command: 'view /repo/a.md' });
    expect(result.surfaceId).not.toBe('surface:slot');
    expect(typed['surface:slot']).toEqual([]);
  });

  it('re-runs the slot for its own file when that preview supersedes one still interrupting it', async () => {
    await mountSlot({ slot: { holdInterrupt: true } });
    const first = await request({ file: 'b.md', preview: true });
    await waitUntil(() => typed['surface:slot'].length === 1);
    // The shell still reports a.md's viewer running: the interrupt has not landed.
    const second = await request({ file: 'a.md', preview: true });
    expect(await answer(first)).toMatchObject({ status: 'superseded', surfaceId: 'surface:slot' });
    await waitUntil(() => typed['surface:slot'].length === 2);
    act(() => returnToPrompt('surface:slot'));
    expect(await answer(second)).toMatchObject({ status: 'adopted', surfaceId: 'surface:slot', command: 'view /repo/a.md' });
    expect(typed['surface:slot']).toEqual(['\x03', '\x03', 'view /repo/a.md\r']);
  });

  it('reveals a pinned keyed match without focus instead of retargeting the slot', async () => {
    installHost();
    await mountWall([{ id: 'surface:slot', params: viewerParams('a.md') }], { doors: [{ id: 'surface:kept', params: viewerParams('b.md', { toolPreview: undefined }) }] });
    shell('surface:a', null);
    shell('surface:slot', 'view /repo/a.md');
    shell('surface:kept', 'view /repo/b.md');
    expect(container.querySelector('[data-door-id="surface:kept"]')).not.toBeNull();
    expect(await answer(await request({ file: 'b.md', preview: true }))).toMatchObject({ status: 'existing', surfaceId: 'surface:kept', minimized: false });
    expect(container.querySelector('[data-door-id="surface:kept"]')).toBeNull();
    expect(container.querySelector('[data-lath-leaf="surface:kept"]')).not.toBeNull();
    expect(focusOf('surface:a')).toBe('true');
    expect(typed['surface:slot']).toEqual([]);
    expect(typed['surface:kept']).toEqual([]);
    expect(await paramsOf('surface:slot')).toMatchObject({ toolTarget: '/repo/a.md', toolPreview: true });
  });

  it.each([
    ['answers from a pinned Tool', 'b.md'],
    ['fails its lookup', 'missing.md'],
  ])('runs the slot\'s own command again when the preview superseding its retarget %s', async (_, file) => {
    const toolControl = installHost();
    const answerLookup = toolControl.getMockImplementation()!;
    toolControl.mockImplementation(async call => call.target === 'missing.md' ? { status: 'error', message: 'no rule matches' } as never : answerLookup(call));
    await mountWall([{ id: 'surface:slot', params: viewerParams('a.md') }], { doors: [{ id: 'surface:kept', params: viewerParams('b.md', { toolPreview: undefined }) }] });
    shell('surface:a', null);
    shell('surface:slot', 'view /repo/a.md', { holdInterrupt: true });
    shell('surface:kept', 'view /repo/b.md');
    const first = await request({ file: 'c.md', preview: true });
    await waitUntil(() => typed['surface:slot'].length === 1);
    const second = await request({ file, preview: true });
    expect(await answer(first)).toMatchObject({ status: 'superseded', surfaceId: 'surface:slot' });
    await waitUntil(() => second.mock.calls.length > 0);
    expect(second.mock.calls[0][0]).toMatchObject(file === 'b.md'
      ? { ok: true, result: { status: 'existing', surfaceId: 'surface:kept' } } : { ok: false, error: 'no rule matches' });
    expect(typed['surface:slot']).toEqual(['\x03']);
    // The viewer exits on its interrupt; nothing replaced it, so it runs again.
    act(() => returnToPrompt('surface:slot'));
    await waitUntil(() => typed['surface:slot'].length === 2);
    expect(typed['surface:slot']).toEqual(['\x03', 'view /repo/a.md\r']);
    expect(await paramsOf('surface:slot')).toMatchObject({ toolTarget: '/repo/a.md', toolPreview: true });
  });

  it('lets the latest preview win: a queued one and one interrupting the slot report superseded', async () => {
    const toolControl = await mountSlot({ slot: { holdInterrupt: true } });
    const first = await request({ file: 'b.md', preview: true });
    await waitUntil(() => typed['surface:slot'].length === 1);
    // The second is still queued behind the first when the third arrives.
    let second!: ReturnType<typeof vi.fn>;
    let third!: ReturnType<typeof vi.fn>;
    await act(async () => {
      second = dispatchTool({ file: 'c.md', preview: true });
      third = dispatchTool({ file: 'd.md', preview: true });
    });
    for (const superseded of [first, second]) {
      expect(await answer(superseded)).toMatchObject({ status: 'superseded', surfaceId: 'surface:slot', command: 'view /repo/a.md' });
    }
    await waitUntil(() => typed['surface:slot'].length === 2);
    act(() => returnToPrompt('surface:slot'));
    expect(await answer(third)).toMatchObject({ status: 'retargeted', surfaceId: 'surface:slot', command: 'view /repo/d.md' });
    expect(typed['surface:slot']).toEqual(['\x03', '\x03', 'view /repo/d.md\r']);
    // The queued one never reached its lookup.
    expect(toolControl.mock.calls.map(([call]) => call.target)).toEqual(['b.md', 'd.md']);
    await waitUntil(() => terminalRegistry.getTerminalPaneState('surface:slot').currentCommand?.rawCommandLine === 'view /repo/d.md');
    expect(await paramsOf('surface:slot')).toMatchObject({ toolTarget: '/repo/d.md', toolPreview: true });
  });

  it('types nothing for a preview superseded while its launch is minted', async () => {
    await mountSlot();
    const minted = Promise.withResolvers<MintedLaunch | null>();
    const mint = vi.spyOn(fake, 'mintToolLaunch').mockImplementationOnce(() => minted.promise);
    const first = await request({ file: 'b.md', preview: true });
    await waitUntil(() => mint.mock.calls.length === 1);
    const second = await request({ file: 'c.md', preview: true });
    await act(async () => minted.resolve({ launch: '0123456789abcdef0123456789abcdef' }));
    expect(await answer(first)).toMatchObject({ status: 'superseded', surfaceId: 'surface:slot' });
    expect(await answer(second)).toMatchObject({ status: 'retargeted', command: 'view /repo/c.md' });
    expect(typed['surface:slot']).toEqual(['\x03', '\x03', 'view /repo/c.md\r']);
  });

  it('runs the slot\'s own Tool again once the preview that interrupted it gives way to one shown elsewhere', async () => {
    installHost();
    await mountWall([{ id: 'surface:slot', params: viewerParams('a.md') }, { id: 'surface:c', params: viewerParams('c.md', { toolPreview: undefined }) }]);
    shell('surface:a', null);
    shell('surface:slot', 'view /repo/a.md');
    shell('surface:c', 'view /repo/c.md');
    const minted = Promise.withResolvers<MintedLaunch | null>();
    const mint = vi.spyOn(fake, 'mintToolLaunch').mockImplementationOnce(() => minted.promise);
    const first = await request({ file: 'b.md', preview: true });
    await waitUntil(() => mint.mock.calls.length === 1);
    const second = await request({ file: 'c.md', preview: true });
    await act(async () => minted.resolve({ launch: '0123456789abcdef0123456789abcdef' }));
    expect(await answer(first)).toMatchObject({ status: 'superseded', surfaceId: 'surface:slot' });
    expect(await answer(second)).toMatchObject({ surfaceId: 'surface:c' });
    await waitUntil(() => typed['surface:slot'].length === 2);
    expect(typed['surface:slot']).toEqual(['\x03', 'view /repo/a.md\r']);
  });

  it('lets a Keep while a retarget is minted win: the slot runs its own Tool again, and the preview opens beside it', async () => {
    await mountSlot();
    const minted = Promise.withResolvers<MintedLaunch | null>();
    const mint = vi.spyOn(fake, 'mintToolLaunch').mockImplementationOnce(() => minted.promise);
    const respond = await request({ file: 'b.md', preview: true });
    await waitUntil(() => mint.mock.calls.length === 1);
    keepByHeader();
    await act(async () => minted.resolve({ launch: '0123456789abcdef0123456789abcdef' }));
    await waitUntil(() => leafCount() === 3);
    const created = newLeaf();
    await startTool(created, 'view /repo/b.md');
    expect(await answer(respond)).toMatchObject({ status: 'created', surfaceId: created });
    expect(typed['surface:slot']).toEqual(['\x03', 'view /repo/a.md\r']);
    expect(await paramsOf('surface:slot')).toMatchObject({ toolTarget: '/repo/a.md' });
  });

  it('answers a retarget only once its line is typed, and ends the designation of one it gave up', async () => {
    await mountSlot();
    const mint = vi.spyOn(fake, 'mintToolLaunch').mockImplementationOnce(async () => {
      // The user takes the slot's prompt back while the launch is minted.
      terminalRegistry.writeUserInput('surface:slot', 'l');
      return { launch: '0123456789abcdef0123456789abcdef' };
    });
    const respond = await request({ file: 'b.md', preview: true });
    await waitUntil(() => respond.mock.calls.length > 0);
    expect(mint).toHaveBeenCalledTimes(1);
    expect(respond.mock.calls[0][0]).toMatchObject({ ok: false });
    expect(typed['surface:slot']).toEqual(['\x03', 'l']);
    expect((await paramsOf('surface:slot'))?.surfaceType).not.toBe('tool');
  });

  it('creates no slot for a preview superseded during its lookup', async () => {
    const toolControl = installHost();
    const lookup = Promise.withResolvers<void>();
    const answerLookup = toolControl.getMockImplementation()!;
    toolControl.mockImplementationOnce(async (call) => { await lookup.promise; return answerLookup(call); });
    await mountWall([]);
    shell('surface:a', 'claude');
    const first = await request({ file: 'a.md', preview: true });
    const second = await request({ file: 'b.md', preview: true });
    await act(async () => lookup.resolve());
    await waitUntil(() => first.mock.calls.length > 0);
    expect(first).toHaveBeenCalledWith({ ok: false, error: 'superseded by a newer preview' });
    await waitUntil(() => leafCount() === 2);
    const created = newLeaf();
    await startTool(created, 'view /repo/b.md');
    expect(await answer(second)).toMatchObject({ status: 'created', surfaceId: created, command: 'view /repo/b.md' });
  });

  it('types no retarget into a slot the user typed into while it was interrupted', async () => {
    await mountSlot({ slot: { holdInterrupt: true } });
    const respond = await request({ file: 'b.md', preview: true });
    await waitUntil(() => typed['surface:slot'].length === 1);
    act(() => terminalRegistry.writeUserInput('surface:slot', 'l'));
    act(() => returnToPrompt('surface:slot'));
    await waitUntil(() => respond.mock.calls.length > 0);
    expect(typed['surface:slot']).toEqual(['\x03', 'l']);
  });

  it('retargets the slot\'s leaf only as its line is written, after the final input check', async () => {
    await mountSlot();
    const mint = fake.mintToolLaunch.bind(fake);
    let release: (() => void) | undefined;
    vi.spyOn(fake, 'mintToolLaunch').mockImplementationOnce((...args) => new Promise(resolve => { release = () => resolve(mint(...args)); }));
    const respond = await request({ file: 'b.md', preview: true });
    await waitUntil(() => release !== undefined);
    expect((await paramsOf('surface:slot'))?.toolTarget).toBe('/repo/a.md');
    act(() => terminalRegistry.writeUserInput('surface:slot', 'l'));
    await act(async () => release!());
    await waitUntil(() => respond.mock.calls.length > 0);
    expect(typed['surface:slot']).toEqual(['\x03', 'l']);
    expect((await paramsOf('surface:slot'))?.toolTarget).not.toBe('/repo/b.md');
  });

  it('holds a typed retarget until its command reports, whatever preview arrives next', async () => {
    await mountSlot({ slot: { holdStart: true } });
    expect(await answer(await request({ file: 'b.md', preview: true }))).toMatchObject({ status: 'retargeted', command: 'view /repo/b.md' });
    const next = await request({ file: 'c.md', preview: true });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
    expect(typed['surface:slot']).toEqual(['\x03', 'view /repo/b.md\r']);
    act(() => reportRunning('surface:slot', 'view /repo/b.md'));
    await waitUntil(() => typed['surface:slot'].length === 4);
    act(() => reportRunning('surface:slot', 'view /repo/c.md'));
    expect(await answer(next)).toMatchObject({ status: 'retargeted', command: 'view /repo/c.md' });
    expect(typed['surface:slot']).toEqual(['\x03', 'view /repo/b.md\r', '\x03', 'view /repo/c.md\r']);
  });

  it('never aborts a slot creation: the newer preview retargets the new slot', async () => {
    heldPanes = true;
    installHost();
    await mountWall([]);
    shell('surface:a', 'claude');
    const first = await request({ file: 'a.md', preview: true });
    await waitUntil(() => leafCount() === 2);
    const created = newLeaf();
    const second = await request({ file: 'b.md', preview: true });
    act(() => shell(created, null));
    expect(await answer(first)).toMatchObject({ status: 'created', surfaceId: created });
    expect(await answer(second)).toMatchObject({ status: 'retargeted', surfaceId: created, command: 'view /repo/b.md' });
    expect(typed[created]).toEqual(['view /repo/a.md\r', '\x03', 'view /repo/b.md\r']);
    expect(leafCount()).toBe(2);
  });

  it('saves a new slot as a plain terminal until its line is written', async () => {
    heldPanes = true;
    installHost();
    await mountWall([]);
    shell('surface:a', null);
    const respond = await request({ file: 'a.md', preview: true });
    await waitUntil(() => leafCount() === 2);
    const created = newLeaf();
    expect((await saved()).lathLayout.leafMeta[created]).toEqual({ component: 'terminal', tabComponent: 'terminal', title: 'viewer' });
    shell(created, null);
    expect(await answer(respond)).toMatchObject({ status: 'created' });
    expect((await saved()).lathLayout.leafMeta[created]).toMatchObject({ component: 'tool', params: { toolTarget: '/repo/a.md', toolPreview: true } });
  });

  it('closes a new slot that never ran its command before a newer preview can claim it', async () => {
    heldPanes = true;
    installHost();
    await mountWall([]);
    shell('surface:a', 'claude');
    const first = await request({ file: 'a.md', preview: true });
    await waitUntil(() => leafCount() === 2);
    const unstarted = newLeaf();
    const second = await request({ file: 'b.md', preview: true });
    // Its mint refused: its launch is off.
    vi.spyOn(fake, 'mintToolLaunch').mockResolvedValueOnce(null);
    shell(unstarted, null, { holdStart: true }, CMD);
    prompt(unstarted);
    await waitUntil(() => first.mock.calls.length > 0);
    expect(first.mock.calls[0][0]).toMatchObject({ ok: false });
    await waitUntil(() => leafCount() === 2 && newLeaf() !== unstarted);
    shell(newLeaf(), null);
    expect(await answer(second)).toMatchObject({ status: 'created', surfaceId: newLeaf(), command: 'view /repo/b.md' });
    expect(await paramsOf(unstarted)).toBeUndefined();
  });

  it('pins a slot on its unsaved-changes report at once, and splits the next slot from it', async () => {
    await mountSlot();
    act(() => recordToolDirty('surface:slot', false));
    act(() => recordToolDirty('surface:slot', null));
    expect(await paramsOf('surface:slot')).toMatchObject({ toolPreview: true });
    act(() => recordToolDirty('surface:slot', true));
    expect(await paramsOf('surface:slot')).not.toHaveProperty('toolPreview');
    const result = await answer(await request({ file: 'b.md', preview: true }));
    expect(result.status).toBe('created');
    expect(typed['surface:slot']).toEqual([]);
    expect(await leafOrder()).toEqual(['surface:a', 'surface:slot', result.surfaceId]);
    await startTool(result.surfaceId, result.command);
  });

  it.each([
    ['its header', keepByHeader],
    ['unsaved changes', () => act(() => recordToolDirty('surface:slot', true))],
  ])('restores a slot kept by %s while a preview interrupts it, and previews in a new slot', async (_, keep) => {
    await mountSlot({ slot: { holdInterrupt: true } });
    const respond = await request({ file: 'b.md', preview: true });
    await waitUntil(() => typed['surface:slot'].length === 1);
    keep();
    act(() => returnToPrompt('surface:slot'));
    const result = await answer(respond);
    expect(result).toMatchObject({ status: 'created', command: 'view /repo/b.md' });
    expect(result.surfaceId).not.toBe('surface:slot');
    expect(typed['surface:slot']).toEqual(['\x03', 'view /repo/a.md\r']);
    expect(terminalRegistry.getTerminalPaneState('surface:slot').currentCommand?.rawCommandLine).toBe('view /repo/a.md');
    const kept = await paramsOf('surface:slot');
    expect(kept).toMatchObject({ toolTarget: '/repo/a.md' });
    expect(kept).not.toHaveProperty('toolPreview');
    expect(await leafOrder()).toEqual(['surface:a', 'surface:slot', result.surfaceId]);
    await startTool(result.surfaceId, result.command);
  });

  it('restores a slot kept while a preview interrupts it, even once that preview is cancelled', async () => {
    await mountSlot({ slot: { holdInterrupt: true } });
    const respond = await request({ file: 'b.md', preview: true });
    await waitUntil(() => typed['surface:slot'].length === 1);
    keepByHeader();
    act(() => requests.abort());
    act(() => returnToPrompt('surface:slot'));
    await waitUntil(() => respond.mock.calls.length > 0);
    expect(respond).toHaveBeenCalledWith({ ok: false, error: 'tool launch cancelled' });
    expect(typed['surface:slot']).toEqual(['\x03', 'view /repo/a.md\r']);
    expect(terminalRegistry.getTerminalPaneState('surface:slot').currentCommand?.rawCommandLine).toBe('view /repo/a.md');
    expect(await paramsOf('surface:slot')).not.toHaveProperty('toolPreview');
    expect(leafCount()).toBe(2);
  });

  it('keeps a slot whose command outlives its interrupt\'s grace, previewing beside it without holding the queue', async () => {
    await mountSlot({ slot: { holdInterrupt: true } });
    // Only the host's state polls, and the clock they read, run on the test's clock.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      const respond = await request({ file: 'b.md', preview: true });
      await waitUntil(() => typed['surface:slot'].length === 1);
      await act(async () => { await vi.advanceTimersByTimeAsync(PREVIEW_INTERRUPT_GRACE_MS - 100); });
      expect(respond).not.toHaveBeenCalled();
      expect(leafCount()).toBe(2);
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      const result = await answer(respond);
      expect(result).toMatchObject({ status: 'created', command: 'view /repo/b.md' });
      expect(result.surfaceId).not.toBe('surface:slot');
      // Kept as it stands: its command still runs, and was never typed again.
      expect(typed['surface:slot']).toEqual(['\x03']);
      expect(terminalRegistry.getTerminalPaneState('surface:slot').currentCommand?.rawCommandLine).toBe('view /repo/a.md');
      expect(await paramsOf('surface:slot')).not.toHaveProperty('toolPreview');
      expect(await paramsOf(result.surfaceId)).toMatchObject({ toolPreview: true, toolTarget: '/repo/b.md' });
      expect(await leafOrder()).toEqual(['surface:a', 'surface:slot', result.surfaceId]);
      // The launch queue is free once the new slot's command reports.
      await startTool(result.surfaceId, result.command);
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(await answer(await request({ file: 'b.md', preview: true }))).toMatchObject({ status: 'existing', surfaceId: result.surfaceId });
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves one marked slot when a preview arrives during the slot\'s close and the close is refused', async () => {
    await mountSlot();
    // Running aux terminal work refuses the close, once the held inspection answers.
    const aux: auxTerminals.AuxTerminal = { id: 'surface:aux-slot', parentId: 'surface:slot' };
    vi.spyOn(auxTerminals, 'getAux').mockImplementation(id => id === 'surface:slot' ? aux : undefined);
    const inspection = Promise.withResolvers<boolean>();
    vi.spyOn(auxTerminals, 'auxHasWork').mockReturnValue(inspection.promise);
    let kill!: ReturnType<typeof vi.fn>;
    await act(async () => { kill = dispatch(SURFACE_CONTROL_METHODS.kill, { surface: 'surface:slot', confirmation: { mode: 'dangerously' } }); });
    const result = await answer(await request({ file: 'b.md', preview: true }));
    expect(result.status).toBe('created');
    await startTool(result.surfaceId, result.command);
    await act(async () => inspection.resolve(true));
    await waitUntil(() => kill.mock.calls.length > 0);
    expect(kill.mock.calls[0][0]).toMatchObject({ ok: false });
    expect(container.querySelector('[data-lath-leaf="surface:slot"]')).not.toBeNull();
    const { leafMeta } = (await saved()).lathLayout;
    expect(Object.keys(leafMeta).filter(id => leafMeta[id].params?.toolPreview === true)).toEqual([result.surfaceId]);
  });

  it('pins the slot for a request from its own Session and splits the new slot from it', async () => {
    await mountSlot();
    const result = await answer(await request({ file: 'b.md', preview: true }, 'surface:slot'));
    expect(result.status).toBe('created');
    expect(typed['surface:slot']).toEqual([]);
    expect(await paramsOf('surface:slot')).not.toHaveProperty('toolPreview');
    expect(await leafOrder()).toEqual(['surface:a', 'surface:slot', result.surfaceId]);
    await startTool(result.surfaceId, result.command);
  });
});

describe('a prompt after the interrupt\'s grace', () => {
  afterEach(() => { vi.useRealTimers(); });

  /** Advance the faked timers inside `act`. */
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  /** Preview b.md into a slot whose viewer is still running when the grace
   *  runs out: the slot is kept and b.md created beside it, whose command has
   *  reported, freeing the launch queue. Only the host's state polls and the
   *  clock they read run on the test's clock unless `clock` fakes more. */
  async function outliveGrace(clock: Parameters<typeof vi.useFakeTimers>[0] = { toFake: ['setInterval', 'clearInterval', 'Date'] }) {
    await mountSlot({ slot: { holdInterrupt: true } });
    vi.useFakeTimers(clock);
    const respond = await request({ file: 'b.md', preview: true });
    expect(typed['surface:slot']).toEqual(['\x03']);
    await advance(PREVIEW_INTERRUPT_GRACE_MS);
    // The new slot's shell reaches its prompt.
    await advance(200);
    const created = respond.mock.calls[0]?.[0]?.result as ToolResult;
    expect(created).toMatchObject({ status: 'created', command: 'view /repo/b.md' });
    await startTool(created.surfaceId, created.command);
    await advance(100);
    return created.surfaceId;
  }

  /** Let a queued retype run, on the real clock. */
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });

  it('types a kept slot\'s command again once its late prompt comes, with the queue free meanwhile', async () => {
    const created = await outliveGrace();
    expect(await answer(await request({ file: 'b.md', preview: true }))).toMatchObject({ status: 'existing', surfaceId: created });
    await advance(500);
    expect(typed['surface:slot']).toEqual(['\x03']);
    act(() => returnToPrompt('surface:slot'));
    await waitUntil(() => typed['surface:slot'].length === 2);
    expect(typed['surface:slot']).toEqual(['\x03', 'view /repo/a.md\r']);
    expect(terminalRegistry.getTerminalPaneState('surface:slot').currentCommand?.rawCommandLine).toBe('view /repo/a.md');
    expect(await paramsOf('surface:slot')).not.toHaveProperty('toolPreview');
  });

  it('leaves a kept slot at its prompt when the user typed into it before the prompt came', async () => {
    let input = 0;
    vi.spyOn(terminalRegistry, 'getSessionInputVersion').mockImplementation(() => input);
    await outliveGrace();
    input += 1;
    act(() => returnToPrompt('surface:slot'));
    await settle();
    expect(typed['surface:slot']).toEqual(['\x03']);
  });

  it('types a superseded slot\'s viewer again once its late prompt comes', async () => {
    installHost();
    await mountWall([{ id: 'surface:slot', params: viewerParams('a.md') }], { doors: [{ id: 'surface:kept', params: viewerParams('b.md', { toolPreview: undefined }) }] });
    shell('surface:a', null);
    shell('surface:slot', 'view /repo/a.md', { holdInterrupt: true });
    shell('surface:kept', 'view /repo/b.md');
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const first = await request({ file: 'c.md', preview: true });
    const second = await request({ file: 'b.md', preview: true });
    expect(await answer(first)).toMatchObject({ status: 'superseded', surfaceId: 'surface:slot' });
    expect(await answer(second)).toMatchObject({ status: 'existing', surfaceId: 'surface:kept' });
    // The last request's own wait for the prompt runs out; the queue is free.
    await advance(PREVIEW_INTERRUPT_GRACE_MS);
    expect(await answer(await request({ file: 'b.md', preview: true }))).toMatchObject({ status: 'existing', surfaceId: 'surface:kept' });
    expect(typed['surface:slot']).toEqual(['\x03']);
    act(() => returnToPrompt('surface:slot'));
    await waitUntil(() => typed['surface:slot'].length === 2);
    expect(typed['surface:slot']).toEqual(['\x03', 'view /repo/a.md\r']);
    expect(await paramsOf('surface:slot')).toMatchObject({ toolTarget: '/repo/a.md', toolPreview: true });
  });

  it('gives up on a prompt later than its window', async () => {
    await outliveGrace({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    await advance(PROMPT_RETURN_TIMEOUT_MS - PREVIEW_INTERRUPT_GRACE_MS);
    act(() => returnToPrompt('surface:slot'));
    await advance(1_000);
    vi.useRealTimers();
    await settle();
    expect(typed['surface:slot']).toEqual(['\x03']);
  });
});

describe('pinning the slot', () => {
  it('pins by open without restarting when the slot shows the file', async () => {
    await mountSlot();
    expect(await answer(await request({ file: 'a.md' }))).toMatchObject({ status: 'existing', surfaceId: 'surface:slot' });
    expect(typed['surface:slot']).toEqual([]);
    expect(await paramsOf('surface:slot')).toMatchObject({ toolTarget: '/repo/a.md', toolKey: ['viewer', '/repo/a.md'] });
    expect(await paramsOf('surface:slot')).not.toHaveProperty('toolPreview');
    expect(await listRow('surface:slot')).not.toHaveProperty('preview');
  });

  it('places an open as if there were no slot once the slot\'s command exited', async () => {
    await mountSlot();
    act(() => returnToPrompt('surface:slot'));
    await flush();
    const result = await answer(await request({ file: 'a.md' }));
    expect(result).toMatchObject({ status: 'created', command: 'view /repo/a.md' });
    expect(result.surfaceId).not.toBe('surface:slot');
    expect(typed['surface:slot']).toEqual([]);
  });

  it('reveals a pinned Tool with the resolved key, leaving a slot showing the file under another Tool alone', async () => {
    installHost();
    const other = viewerParams('a.md', { command: 'other /repo/a.md', toolArgv: ['other', '/repo/a.md'], toolName: 'other', toolKey: undefined });
    await mountWall([{ id: 'surface:slot', params: other }], { doors: [{ id: 'surface:kept', params: viewerParams('a.md', { toolPreview: undefined }) }] });
    shell('surface:a', null);
    shell('surface:slot', 'other /repo/a.md');
    shell('surface:kept', 'view /repo/a.md');
    expect(await answer(await request({ file: 'a.md' }))).toMatchObject({ status: 'existing', surfaceId: 'surface:kept', minimized: false });
    expect(typed['surface:slot']).toEqual([]);
    expect(typed['surface:kept']).toEqual([]);
    expect(await paramsOf('surface:slot')).toMatchObject({ toolName: 'other', toolTarget: '/repo/a.md', toolPreview: true });
  });

  it('restores a slot kept while an open with another Tool interrupts it, and opens beside it', async () => {
    await mountSlot({ caller: 'claude', slot: { holdInterrupt: true } });
    const respond = await request({ file: 'a.md', tool: 'other' });
    await waitUntil(() => typed['surface:slot'].length === 1);
    keepByHeader();
    act(() => returnToPrompt('surface:slot'));
    await waitUntil(() => leafCount() === 3);
    const created = newLeaf();
    await startTool(created, 'other /repo/a.md');
    expect(await answer(respond)).toMatchObject({ status: 'created', surfaceId: created });
    expect(typed['surface:slot']).toEqual(['\x03', 'view /repo/a.md\r']);
    expect(await paramsOf('surface:slot')).toMatchObject({ toolName: 'viewer', toolTarget: '/repo/a.md' });
  });

  it('retargets then pins when open names another Tool for the file the slot shows', async () => {
    await mountSlot();
    expect(await answer(await request({ file: 'a.md', tool: 'other' }))).toMatchObject({ status: 'retargeted', surfaceId: 'surface:slot', command: 'other /repo/a.md' });
    expect(typed['surface:slot']).toEqual(['\x03', 'other /repo/a.md\r']);
    await waitUntil(() => terminalRegistry.getTerminalPaneState('surface:slot').currentCommand?.rawCommandLine === 'other /repo/a.md');
    const params = await paramsOf('surface:slot');
    expect(params).toMatchObject({ toolName: 'other', toolArgv: ['other', '/repo/a.md'], toolTarget: '/repo/a.md' });
    expect(params).not.toHaveProperty('toolPreview');
    // The new Tool declares no key; the old one's does not linger.
    expect(params?.toolKey).toBeUndefined();
    // The previous Tool's default title follows the Tool.
    expect(await titleOf('surface:slot')).toBe('other');
  });

  it('keeps a renamed slot\'s title across a retarget to another Tool', async () => {
    await mountSlot({ title: 'notes' });
    expect(await answer(await request({ file: 'a.md', tool: 'other' }))).toMatchObject({ status: 'retargeted', surfaceId: 'surface:slot' });
    await waitUntil(() => terminalRegistry.getTerminalPaneState('surface:slot').currentCommand?.rawCommandLine === 'other /repo/a.md');
    expect(await titleOf('surface:slot')).toBe('notes');
  });

  it('pins without interrupting when the slot\'s own Session opens its file with another Tool', async () => {
    await mountSlot();
    const respond = await request({ file: 'a.md', tool: 'other' }, 'surface:slot');
    await waitUntil(() => leafCount() === 3);
    const created = newLeaf();
    await startTool(created, 'other /repo/a.md');
    expect(await answer(respond)).toMatchObject({ status: 'created', surfaceId: created });
    expect(typed['surface:slot']).toEqual([]);
    expect(await paramsOf('surface:slot')).not.toHaveProperty('toolPreview');
  });

  it('leaves the slot alone for a fresh open of its file', async () => {
    await mountSlot({ caller: 'claude' });
    const respond = await request({ file: 'a.md', fresh: true });
    await waitUntil(() => leafCount() === 3);
    const created = newLeaf();
    await startTool(created, 'view /repo/a.md');
    expect(await answer(respond)).toMatchObject({ status: 'created', surfaceId: created });
    expect(await paramsOf('surface:slot')).toMatchObject({ toolPreview: true });
  });

  it('pins on a double-click of its header, and a press past the threshold drags it instead', async () => {
    await mountSlot();
    const label = container.querySelector<HTMLElement>('[data-pane-title-for="surface:slot"]')!;
    const leaf = container.querySelector<HTMLElement>('[data-lath-leaf="surface:slot"]')!;
    act(() => label.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 15, button: 0 })));
    act(() => window.dispatchEvent(new MouseEvent('pointermove', { clientX: 104, clientY: 15 })));
    expect(leaf.style.opacity).toBe('');
    act(() => window.dispatchEvent(new MouseEvent('pointermove', { clientX: 120, clientY: 15 })));
    expect(leaf.style.opacity).toBe('0.6');
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(leaf.style.opacity).toBe('');
    expect(await paramsOf('surface:slot')).toMatchObject({ toolPreview: true });
    keepByHeader();
    expect(await paramsOf('surface:slot')).not.toHaveProperty('toolPreview');
    expect(container.querySelector('[data-lath-leaf="surface:slot"] .italic')).toBeNull();
  });

  it('pins from Keep open in its terminal context, which only a slot offers', async () => {
    await mountSlot();
    const keepOpen = () => container.querySelector<HTMLButtonElement>('[data-terminal-context] button[aria-label="Keep open"]');
    await act(async () => {
      container.querySelector('[data-pane-header-for="surface:slot"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 15 }));
    });
    expect(document.activeElement?.closest('[data-terminal-context]')).not.toBeNull();
    const keep = keepOpen()!;
    expect(keep.tabIndex).toBe(0);
    act(() => keep.focus());
    await act(async () => keep.click());
    expect(await paramsOf('surface:slot')).not.toHaveProperty('toolPreview');
    // Pinned, it is an ordinary Tool, whose open context offers nothing to keep.
    expect(container.querySelector('[data-terminal-context]')).not.toBeNull();
    expect(keepOpen()).toBeNull();
    expect(document.activeElement?.closest('[data-terminal-context]')).not.toBeNull();
  });

  it('pins by a named launch of its Tool and file, as by open', async () => {
    await mountSlot();
    expect(await answer(await request({ name: 'viewer', args: ['a.md'] }))).toMatchObject({ status: 'existing', surfaceId: 'surface:slot' });
    expect(typed['surface:slot']).toEqual([]);
    expect(await paramsOf('surface:slot')).not.toHaveProperty('toolPreview');
  });

  it('never lets a marked slot answer a keyed launch of its Tool', async () => {
    const toolControl = await mountSlot({ caller: 'claude' });
    // Keyed on the file without taking it as `$TARGET`: no target, so only
    // keyed dedupe could find the slot.
    toolControl.mockImplementationOnce(async request => ({ ...openLookup(request.args![0]), target: undefined }));
    const respond = await request({ name: 'viewer', args: ['a.md'] });
    await waitUntil(() => leafCount() === 3);
    const created = newLeaf();
    await startTool(created, 'view /repo/a.md');
    expect(await answer(respond)).toMatchObject({ status: 'created', surfaceId: created });
    expect(typed['surface:slot']).toEqual([]);
  });
});

describe('a serving slot', () => {
  it('retires its browser when retargeted', async () => {
    installHost();
    const close = vi.spyOn(browserController, 'closeBrowserSurface');
    const serving = { url: 'http://localhost:6006/', renderMode: 'iframe', toolAnnouncedPort: 6006, toolAnnouncedPath: '/' };
    // Running before mount, so the serving poll finds its command current.
    shell('surface:a', null);
    shell('surface:slot', 'view /repo/a.md');
    await mountWall([{ id: 'surface:slot', params: viewerParams('a.md', serving) }]);
    expect(close).not.toHaveBeenCalled();
    expect(await answer(await request({ file: 'b.md', preview: true }))).toMatchObject({ status: 'retargeted', surfaceId: 'surface:slot' });
    expect(close).toHaveBeenCalledWith('surface:slot', expect.objectContaining({ url: 'http://localhost:6006/', toolTarget: '/repo/a.md' }));
    await waitUntil(() => terminalRegistry.getTerminalPaneState('surface:slot').currentCommand?.rawCommandLine === 'view /repo/b.md');
    const params = await paramsOf('surface:slot');
    expect(params).toMatchObject({ toolTarget: '/repo/b.md' });
    for (const field of ['url', 'renderMode', 'toolAnnouncedPort', 'toolAnnouncedPath']) expect(params?.[field]).toBeUndefined();
  });
});

describe('a folder in the slot', () => {
  /** The host's built-in folder viewer answer for a directory, else a file's. */
  function installFolderHost() {
    const toolControl = vi.fn(async (request: { op: string; target?: string; tool?: string; preview?: boolean }) => {
      if (request.target !== 'docs') return openLookup(request.target!, request.tool);
      const target = '/repo/docs';
      return { status: 'ok' as const, scope: 'builtin' as const, projectRoot: '/repo', path: '<built-in>', name: 'folder',
        run: ['dor', '__view-folder', target], key: [target], render: 'iframe' as const, port: 'announced' as const, warnings: [], target };
    });
    Object.assign(fake, { toolControl });
    return toolControl;
  }

  it('shows a previewed folder in the slot through the folder viewer', async () => {
    const toolControl = installFolderHost();
    await mountWall([{ id: 'surface:slot', params: viewerParams('a.md') }]);
    shell('surface:a', null);
    shell('surface:slot', 'view /repo/a.md');
    const result = await answer(await request({ file: 'docs', preview: true }));
    expect(toolControl).toHaveBeenCalledWith({ op: 'open', target: 'docs', cwd: '/repo', tool: undefined, preview: true });
    expect(result).toMatchObject({ status: 'retargeted', surfaceId: 'surface:slot', command: 'dor __view-folder /repo/docs' });
    await waitUntil(() => terminalRegistry.getTerminalPaneState('surface:slot').currentCommand?.rawCommandLine === 'dor __view-folder /repo/docs');
    expect(await paramsOf('surface:slot')).toMatchObject({
      toolScope: 'builtin', toolName: 'folder', toolTarget: '/repo/docs', toolKey: ['folder', '/repo/docs'], toolPreview: true,
    });
    // The user Tool's origin went with it: a built-in has none.
    expect(await paramsOf('surface:slot')).not.toHaveProperty('toolOrigin');
    expect(await listRow('surface:slot')).toMatchObject({ toolName: 'folder', toolScope: 'builtin' });
    expect(await listRow('surface:slot')).not.toHaveProperty('toolOrigin');
  });

  it('pins a folder viewer in the slot when it selects a file, previewing that file in a new slot beside it', async () => {
    installFolderHost();
    const folder = {
      surfaceType: 'tool', command: 'dor __view-folder /repo/docs', toolArgv: ['dor', '__view-folder', '/repo/docs'], cwd: '/repo',
      toolName: 'folder', toolScope: 'builtin', toolRender: 'iframe', toolPort: 'announced', toolKey: ['folder', '/repo/docs'],
      toolTarget: '/repo/docs', toolPreview: true,
    };
    await mountWall([{ id: 'surface:slot', params: folder }]);
    shell('surface:a', null);
    shell('surface:slot', 'dor __view-folder /repo/docs');
    const result = await answer(await request({ file: 'docs/a.md', preview: true, cwd: '/repo/docs' }, 'surface:slot'));
    expect(result).toMatchObject({ status: 'created', command: 'view /repo/docs/a.md' });
    expect(typed['surface:slot']).toEqual([]);
    expect(await paramsOf('surface:slot')).not.toHaveProperty('toolPreview');
    expect(await paramsOf(result.surfaceId)).toMatchObject({ toolPreview: true, toolTarget: '/repo/docs/a.md' });
    expect(await leafOrder()).toEqual(['surface:a', 'surface:slot', result.surfaceId]);
    await startTool(result.surfaceId, result.command);
  });
});

describe('an OSC 367 open', () => {
  const folder = {
    surfaceType: 'tool', command: 'dor __view-folder /repo/docs', toolArgv: ['dor', '__view-folder', '/repo/docs'], cwd: '/repo',
    toolName: 'folder', toolScope: 'builtin', toolRender: 'iframe', toolPort: 'announced', toolKey: ['folder', '/repo/docs'],
    toolTarget: '/repo/docs',
  };
  const failure = "no Tool matches '/repo/docs/x.pdf'; add an open rule";
  /** A folder view's own pick unless `trusted` is false, as a link's would be. */
  const open = (path: string, preview: boolean, trusted = true, fragment?: string) =>
    ({ kind: 'toolOpen' as const, open: { path, place: preview ? 'preview' as const : 'new' as const, trusted, ...(fragment ? { fragment } : {}) } });
  /** Live output from Session `id`, as its host forwards it. */
  const emit = (id: string, ...events: ReturnType<typeof open>[]) => act(async () => applyLiveToolEvents(id, events));

  /** The host: `x.pdf` has no Tool; anything else opens in the viewer. */
  async function mountFolder(running = folder.command) {
    const toolControl = vi.fn(async (request: { op: string; target?: string }) => request.target === '/repo/docs/x.pdf'
      ? { status: 'error' as const, message: failure }
      : openLookup(request.target!.slice('/repo/'.length)));
    Object.assign(fake, { toolControl });
    await mountWall([{ id: 'folder', params: folder }]);
    shell('surface:a', null);
    shell('folder', running);
    return toolControl;
  }
  /** The slot the requests created beside the folder viewer, its command
   *  then observed running, which releases the launch lock. */
  async function createdSlot(): Promise<Record<string, unknown> | undefined> {
    await waitUntil(() => container.querySelectorAll('[data-lath-leaf]').length === 3);
    const id = (await leafOrder())[2];
    // Saved as a Tool once its line is written.
    await waitUntil(() => typed[id]?.length > 0);
    const params = await paramsOf(id);
    await startTool(id, String(params?.command));
    return params;
  }

  it('previews a running Tool\'s select as its Session\'s dor open, and replay never opens again', async () => {
    const toolControl = await mountFolder();
    await emit('folder', open('/repo/docs/a.md', true));
    const created = await createdSlot();
    expect(created).toMatchObject({ toolPreview: true, toolTarget: '/repo/docs/a.md' });
    // Its output chose the file: no `dor` caller launched it.
    expect(created).not.toHaveProperty('toolLaunch');
    expect(toolControl.mock.calls.map(([request]) => request)).toEqual([
      { op: 'open', target: '/repo/docs/a.md', cwd: '/repo', tool: undefined, preview: true },
    ]);
    act(() => { parseReplay('folder', `\x1b]367;open;${JSON.stringify({ v: 1, path: '/repo/docs/b.md', place: 'preview', trusted: true })}\x07`); });
    await flush();
    expect(toolControl).toHaveBeenCalledTimes(1);
  });

  it('previews in the slot an open\'s `slot` names, a slot of its own beside the unkeyed one', async () => {
    await mountFolder();
    await emit('folder', { kind: 'toolOpen', open: { path: '/repo/docs/a.md', place: 'preview', trusted: true, slot: '/repo/docs' } } as ReturnType<typeof open>);
    expect(await createdSlot()).toMatchObject({ toolPreview: '/repo/docs', toolTarget: '/repo/docs/a.md' });
    const keyed = (await leafOrder())[2];
    await emit('folder', open('/repo/docs/b.md', true));
    await waitUntil(() => leafCount() === 4);
    const unkeyed = (await leafOrder()).find(id => !['surface:a', 'folder', keyed].includes(id))!;
    await waitUntil(() => typed[unkeyed]?.length > 0);
    expect(await paramsOf(unkeyed)).toMatchObject({ toolPreview: true, toolTarget: '/repo/docs/b.md' });
    await startTool(unkeyed, String((await paramsOf(unkeyed))?.command));
  });

  it('shows a failed select in the slot through the error viewer', async () => {
    await mountFolder();
    await emit('folder', open('/repo/docs/x.pdf', true));
    expect(await createdSlot()).toMatchObject({
      toolPreview: true, toolScope: 'builtin', toolName: 'error', toolTarget: '/repo/docs/x.pdf',
      toolArgv: ['dor', '__view-error', '/repo/docs/x.pdf', failure],
    });
  });

  it('shows a failed activate in the slot too, unless a newer open from that Tool followed', async () => {
    const toolControl = await mountFolder();
    await emit('folder', open('/repo/docs/x.pdf', false));
    expect(await createdSlot()).toMatchObject({ toolPreview: true, toolName: 'error', toolTarget: '/repo/docs/x.pdf' });
    expect(toolControl.mock.calls.map(([request]) => (request as { preview?: boolean }).preview)).toEqual([undefined, true]);
  });

  it('takes a document link\'s path for an untrusted new open: its failure shows on the Tool, never in the slot', async () => {
    const toolControl = await mountFolder();
    await emit('folder', open('/repo/docs/x.pdf', false, false));
    // The navigation banner on the folder viewer's own pane.
    await waitUntil(() => [...container.querySelectorAll('[role="alert"]')].some(alert => alert.textContent === failure));
    await flush();
    expect(container.querySelectorAll('[data-lath-leaf]')).toHaveLength(2);
    expect(toolControl.mock.calls.map(([request]) => (request as { preview?: boolean }).preview)).toEqual([undefined]);
  });

  it('asks before an untrusted preview of a page that runs its own script, and a declined one opens nothing', async () => {
    await mountFolder();
    await emit('folder', open('/repo/docs/page.html', true, false));
    await waitUntil(() => getExternalLinkConfirmationSnapshot()?.uri === '/repo/docs/page.html');
    act(() => dialogButton('Cancel').click());
    await flush();
    expect(container.querySelectorAll('[data-lath-leaf]')).toHaveLength(2);
    // The user's own pick previews at once.
    await emit('folder', open('/repo/docs/page.html', true));
    expect(await createdSlot()).toMatchObject({ toolPreview: true, toolTarget: '/repo/docs/page.html' });
    expect(getExternalLinkConfirmationSnapshot()).toBeNull();
  });

  it('shows an untrusted preview\'s failed lookup in the error viewer without asking, as it runs no script of the file', async () => {
    await mountFolder();
    Object.assign(fake, { toolControl: vi.fn(async () => ({ status: 'error' as const, message: failure })) });
    await emit('folder', open('/repo/docs/page.html', true, false));
    expect(await createdSlot()).toMatchObject({ toolName: 'error', toolTarget: '/repo/docs/page.html' });
    expect(getExternalLinkConfirmationSnapshot()).toBeNull();
  });

  describe('from a Tool showing no document', () => {
    const board = { surfaceType: 'tool', command: 'board', toolArgv: ['board'], cwd: '/repo', toolName: 'board', toolScope: 'user', toolRender: 'iframe', toolPort: 'announced' };
    async function mountBoard() {
      const toolControl = installHost();
      await mountWall([{ id: 'board', params: board }]);
      shell('surface:a', null);
      shell('board', 'board');
      return toolControl;
    }
    const send = (path: string, place: 'self' | 'new', trusted: boolean) =>
      act(async () => applyLiveToolEvents('board', [{ kind: 'toolOpen', open: { path, place, trusted } }]));

    it('opens an untrusted new open in another pane, from its own directory, after the script question', async () => {
      const toolControl = await mountBoard();
      await send('/elsewhere/page.html', 'new', false);
      await waitUntil(() => getExternalLinkConfirmationSnapshot()?.uri === '/elsewhere/page.html');
      act(() => dialogButton('Open file').click());
      expect(await createdSlot()).toMatchObject({ toolTarget: '/elsewhere/page.html' });
      expect(toolControl.mock.calls.map(([request]) => request)).toEqual([{ op: 'open', target: '/elsewhere/page.html', cwd: '/repo', tool: undefined }]);
    });

    // Showing no folder, it has no list the user could have picked from.
    it.each([true, false])('opens a current open (trusted: %s) in another pane through document navigation, after the script question, leaving the Tool as it was', async trusted => {
      const toolControl = await mountBoard();
      await send('/elsewhere/page.html', 'self', trusted);
      await waitUntil(() => getExternalLinkConfirmationSnapshot()?.uri === '/elsewhere/page.html');
      act(() => dialogButton('Open file').click());
      expect(await createdSlot()).toMatchObject({ toolTarget: '/elsewhere/page.html' });
      expect(getExternalLinkConfirmationSnapshot()).toBeNull();
      expect(toolControl.mock.calls.map(([request]) => request)).toEqual([{ op: 'open', target: '/elsewhere/page.html', cwd: '/repo', tool: undefined }]);
      expect(await paramsOf('board')).toMatchObject({ command: 'board' });
      expect(await paramsOf('board')).not.toHaveProperty('toolTarget');
    });

    it('refuses Back from a Tool showing no document', async () => {
      await mountBoard();
      const back = await request({ history: 'back', link: 'current' }, 'board');
      await waitUntil(() => back.mock.calls.length > 0);
      expect(back.mock.calls[0][0]).toEqual({ ok: false, error: 'invalid Tool navigation' });
    });
  });

  it('opens a trusted pick in a new pane without asking', async () => {
    await mountFolder();
    await emit('folder', open('/repo/docs/page.html', false));
    expect(await createdSlot()).toMatchObject({ toolTarget: '/repo/docs/page.html' });
    expect(getExternalLinkConfirmationSnapshot()).toBeNull();
  });

  it('asks before a trusted pick outside the folder it shows, which its page never listed', async () => {
    installHost();
    await mountWall([{ id: 'folder', params: folder }]);
    shell('surface:a', null);
    shell('folder', folder.command);
    await emit('folder', open('/elsewhere/page.html', false));
    await waitUntil(() => getExternalLinkConfirmationSnapshot()?.uri === '/elsewhere/page.html');
  });

  it('carries a preview\'s fragment to the run of the slot it creates', async () => {
    await mountFolder();
    await emit('folder', open('/repo/docs/a.md', true, true, 'setup'));
    await createdSlot();
    expect(await handed((await leafOrder())[2], 4001)).toEqual({ v: 1, fragment: 'setup' });
  });

  it('carries a preview\'s fragment to the run of the slot it retargets', async () => {
    installHost();
    await mountWall([{ id: 'folder', params: folder }, { id: 'surface:slot', params: viewerParams('a.md') }]);
    shell('surface:a', null);
    shell('folder', folder.command);
    shell('surface:slot', 'view /repo/a.md');
    await emit('folder', open('/repo/docs/b.md', true, true, 'usage'));
    await untilTarget('/repo/docs/b.md');
    expect(await handed('surface:slot', 4002)).toEqual({ v: 1, fragment: 'usage' });
  });

  it('drops a failed activate\'s retry once a newer open follows it', async () => {
    const toolControl = await mountFolder();
    await emit('folder', open('/repo/docs/x.pdf', false), open('/repo/docs/a.md', true));
    expect(await createdSlot()).toMatchObject({ toolPreview: true, toolTarget: '/repo/docs/a.md' });
    await flush();
    expect(toolControl.mock.calls.map(([request]) => request.target)).toEqual(['/repo/docs/x.pdf', '/repo/docs/a.md']);
  });

  /** Bytes from `id`'s PTY, through the host's own parse. */
  const output = (id: string, ...chunks: string[]) => act(async () => { for (const chunk of chunks) fake.sendOutput(id, chunk); });
  const osc = (body: string) => `\x1b]${body}\x07`;
  const openBytes = (path: string, key: string) => openSequence({ path, place: 'preview', trusted: true }, key);

  it('refuses an open without the run\'s key, even after a start reporting the Tool\'s own command', async () => {
    const toolControl = await mountFolder('cat notes.txt');
    await output('folder',
      osc('633;D;0') + osc('633;A') + osc('633;B') + osc(`633;E;${folder.command}`) + osc('633;C'),
      openBytes('/repo/docs/a.md', 'A'.repeat(22)));
    await flush();
    expect(toolControl).not.toHaveBeenCalled();
    expect(container.querySelectorAll('[data-lath-leaf]')).toHaveLength(2);
  });

  it('acts on an open from the run the host launched in a Tool', async () => {
    const toolControl = installHost();
    await mountWall([{ id: 'surface:slot', params: viewerParams('a.md') }]);
    shell('surface:a', null);
    shell('surface:slot', 'view /repo/a.md', {}, ZSH);
    // The slot's shell reports through its PTY, as a real one does, and its
    // launch line redeems the run's key as its `dor __tool-key` would.
    let key = '';
    fake.setInputHandler('surface:slot', data => {
      const launched = parseToolLaunchLine(data.slice(0, -1));
      if (launched) key = fake.redeemToolLaunch('surface:slot', launched.launch) ?? '';
      fake.sendOutput('surface:slot', data === '\x03'
        ? `^C${osc('633;D;130')}${osc('633;A')}${osc('633;B')}`
        : `\r\n${osc(`633;E;${data.slice(0, -1).replace(/;/g, '\\x3b')}`)}${osc('633;C')}`);
    });
    expect(await answer(await request({ file: 'b.md', preview: true }))).toMatchObject({ status: 'retargeted', surfaceId: 'surface:slot' });
    expect(key).not.toBe('');
    await output('surface:slot', openBytes('/repo/c.md', key));
    await waitUntil(() => toolControl.mock.calls.some(([call]) => call.target === '/repo/c.md'));
    await startTool(newLeaf(), 'view /repo/c.md');
  });

  it('ignores an ordinary terminal', async () => {
    const toolControl = await mountFolder();
    await emit('surface:a', open('/repo/docs/a.md', true));
    await flush();
    expect(toolControl).not.toHaveBeenCalled();
    expect(container.querySelectorAll('[data-lath-leaf]')).toHaveLength(2);
  });
});

describe('a terminal link', () => {
  // The first open choice: the link's first viewer, or the script question's Open file.
  const openFileButton = () => [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
    .find(button => button.textContent?.replace(/\[[^\]]*\]/g, '').trim().startsWith('Open'))!;

  it('confirms a labelled link through the real Wall and pins its existing preview', async () => {
    await mountSlot();
    fake.toolControl = vi.fn(async request => request.op === 'open-handlers'
      ? { status: 'open-handlers' as const, handlers: { handlers: [{ tool: 'viewer', description: 'view', reason: 'open rule' }], config: '/config/dormouse.yml' } }
      : openLookup('a.md'));
    await act(async () => activateTerminalLink('surface:a', new MouseEvent('click', { detail: 1 }), 'file:///repo/a.md', '[Report]'));
    expect(getExternalLinkConfirmationSnapshot()).not.toBeNull();
    expect(fake.toolControl).toHaveBeenCalledTimes(1);
    await act(async () => openFileButton().click());
    await waitUntil(() => getExternalLinkConfirmationSnapshot() === null);
    expect(fake.toolControl).toHaveBeenLastCalledWith({ op: 'open', target: 'file:///repo/a.md', cwd: '/repo', tool: undefined });
    expect(container.querySelector('[data-lath-leaf="surface:slot"] .italic')).toBeNull();
    expect(container.querySelectorAll('[data-lath-leaf]')).toHaveLength(2);
  });

  it.each(['labelled', 'failed preview'])('asks again for the resolved script target after a %s fallback', async (fallback) => {
    await mountSlot();
    let first = true;
    fake.toolControl = vi.fn(async request => {
      if (request.op === 'open-handlers') return {
        status: 'open-handlers' as const,
        handlers: { handlers: [{ tool: 'viewer', description: 'view', reason: 'open rule' }], config: '/config/dormouse.yml' },
      };
      if (fallback === 'failed preview' && first) {
        first = false;
        throw new Error('Preview unavailable');
      }
      // The host resolves a harmless-looking symlink to a page with scripts.
      return openLookup('/elsewhere/private page.html');
    });
    const uri = 'file:///repo/notes.txt';
    await act(async () => activateTerminalLink('surface:a', new MouseEvent('click', { detail: 1 }), uri, fallback === 'labelled' ? '[Notes]' : 'notes.txt'));
    await waitUntil(() => getExternalLinkConfirmationSnapshot()?.uri === uri);
    await waitUntil(() => !openFileButton().disabled);
    await act(async () => openFileButton().click());
    await waitUntil(() => getExternalLinkConfirmationSnapshot()?.uri === '/elsewhere/private page.html');
    expect(document.body.textContent).toContain('runs its own scripts');
    expect(typed['surface:a']).toEqual([]);
    expect(typed['surface:slot']).toEqual([]);
    await act(async () => dialogButton('Cancel').click());
    await flush();
    expect(typed['surface:a']).toEqual([]);
    expect(typed['surface:slot']).toEqual([]);
    expect(await paramsOf('surface:slot')).toMatchObject({ toolTarget: '/repo/a.md' });
  });

  it('reports a closed source instead of opening next to an unrelated terminal', async () => {
    await mountSlot();
    fake.toolControl = vi.fn(async () => ({ status: 'open-handlers' as const, handlers: { handlers: [], config: '/config/dormouse.yml' } }));
    await act(async () => activateTerminalLink('closed-pane', new MouseEvent('click', { detail: 1 }), 'file:///repo/a.md', '[Report]'));
    await act(async () => openFileButton().click());
    await waitUntil(() => document.body.querySelector('[role="alert"]') !== null);
    expect(getExternalLinkConfirmationSnapshot()).not.toBeNull();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('The originating terminal is no longer available.');
    expect(fake.toolControl).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll('[data-lath-leaf]')).toHaveLength(2);
  });

  it('previews a local file link on a click and pins it on a double-click', async () => {
    const toolControl = await mountSlot();
    // The host resolves a link's URL to the file it names.
    toolControl.mockImplementation(async request => openLookup(new URL(request.target!).pathname.slice('/repo/'.length)));
    const click = (detail: number) => act(async () => activateTerminalLink('surface:a', new MouseEvent('click', { detail }), 'file:///repo/a.md', 'a.md'));
    await click(1);
    await click(2);
    await waitUntil(() => container.querySelector('[data-lath-leaf="surface:slot"] .italic') === null);
    expect(toolControl.mock.calls.map(([request]) => request)).toEqual([
      { op: 'open', target: 'file:///repo/a.md', cwd: '/repo', tool: undefined, preview: true },
      { op: 'open', target: 'file:///repo/a.md', cwd: '/repo', tool: undefined },
    ]);
    expect(typed['surface:slot']).toEqual([]);
    expect(getExternalLinkConfirmationSnapshot()).toBeNull();
  });
});

describe('a switching slot', () => {
  /** a.md's viewer serving at 6006, framed before mount so the serving poll
   *  finds its command current. */
  async function mountServingSlot(options: ShellOptions = {}) {
    const toolControl = installHost();
    shell('surface:a', null);
    shell('surface:slot', 'view /repo/a.md', options);
    await mountWall([{ id: 'surface:slot', params: viewerParams('a.md', {
      url: 'http://localhost:6006/', renderMode: 'iframe', toolAnnouncedPort: 6006, toolAnnouncedPath: '/',
    }) }]);
    return toolControl;
  }

  const inSlot = <T extends Element>(selector: string) => Array.from(container.querySelectorAll<T>(`[data-lath-leaf="surface:slot"] ${selector}`));
  const frames = () => inSlot<HTMLIFrameElement>('iframe');
  const layerOf = (element: Element) => element.closest<HTMLElement>('[data-browser-layer]')!;
  const terminalHalf = () => inSlot<HTMLElement>('[data-tool-half="terminal"]')[0];
  const browserHalf = () => inSlot<HTMLElement>('[data-tool-half="browser"]')[0];
  const ghosted = (element: Element) => /\bpreview-ghost\b/.test(element.className);
  /** The slot's new command serves at `port`, as a viewer announces it. */
  const serve = (port: number) => {
    fake.setOpenPorts('surface:slot', [{ protocol: 'tcp', family: 'IPv4', address: '127.0.0.1', port, pid: 1 }]);
    act(() => recordToolAnnounce('surface:slot', { port, path: '/', name: null, dehydrate: false }));
  };
  const runs = (line: string) => () => terminalRegistry.getTerminalPaneState('surface:slot').currentCommand?.rawCommandLine === line;
  const sleep = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });

  it('holds the old frame as a blurred ghost until the new one loads, remounting neither', async () => {
    await mountServingSlot();
    const [old] = frames();
    expect(ghosted(layerOf(old))).toBe(false);
    const respond = await request({ file: 'b.md', preview: true });
    // The same frame, blurred and inert.
    expect(layerOf(old).className).toContain('preview-ghost');
    expect(layerOf(old).hasAttribute('inert')).toBe(true);
    expect(await answer(respond)).toMatchObject({ status: 'retargeted' });
    await waitUntil(runs('view /repo/b.md'));
    // Retired, the Tool has no URL, yet its terminal face never shows.
    expect((await paramsOf('surface:slot'))?.url).toBeUndefined();
    expect(terminalHalf().style.visibility).toBe('hidden');
    expect(browserHalf().style.visibility).toBe('');
    expect(container.querySelector('[data-lath-leaf="surface:slot"] [data-browser-display-trigger]')).not.toBeNull();
    expect(frames()).toEqual([old]);

    serve(7007);
    await waitUntil(() => frames().length === 2);
    const [ghost, next] = frames();
    expect(ghost).toBe(old);
    expect(layerOf(next).getAttribute('data-browser-layer')).toBe('incoming');
    expect(layerOf(next).className).toContain('opacity-0');
    await act(async () => { next.dispatchEvent(new Event('load')); });
    await harness.flushFrame();
    // Reduced motion swaps at once: the ghost goes, the new frame is kept.
    expect(frames()).toEqual([next]);
    expect(old.isConnected).toBe(false);
    expect(layerOf(next).getAttribute('data-browser-layer')).toBe('live');
    expect(layerOf(next).className).not.toContain('opacity-0');
    expect(layerOf(next).hasAttribute('inert')).toBe(false);
  });

  it('blurs the slot as the preview arrives, before its lookup answers', async () => {
    const toolControl = await mountServingSlot();
    const lookup = Promise.withResolvers<void>();
    const answerLookup = toolControl.getMockImplementation()!;
    toolControl.mockImplementationOnce(async (call) => { await lookup.promise; return answerLookup(call); });
    const respond = await request({ file: 'b.md', preview: true });
    // Read before the lookup is released, which a failed expect would never do.
    const early = { answered: respond.mock.calls.length > 0, blurred: ghosted(layerOf(frames()[0])) };
    await act(async () => lookup.resolve());
    expect(early).toEqual({ answered: false, blurred: true });
    expect(await answer(respond)).toMatchObject({ status: 'retargeted' });
  });

  it('unblurs at once for a preview that does not retarget the slot', async () => {
    await mountServingSlot();
    const [old] = frames();
    expect(await answer(await request({ file: 'a.md', preview: true }))).toMatchObject({ status: 'existing' });
    expect(ghosted(layerOf(old))).toBe(false);
    expect(layerOf(old).hasAttribute('inert')).toBe(false);
    expect(frames()).toEqual([old]);
  });

  it('keeps the ghost through a superseded preview, never capturing the half-switched pane', async () => {
    await mountServingSlot({ holdInterrupt: true });
    const [old] = frames();
    const first = await request({ file: 'b.md', preview: true });
    await waitUntil(() => typed['surface:slot'].length === 1);
    const second = await request({ file: 'c.md', preview: true });
    expect(await answer(first)).toMatchObject({ status: 'superseded' });
    expect(ghosted(layerOf(old))).toBe(true);
    await waitUntil(() => typed['surface:slot'].length === 2);
    act(() => returnToPrompt('surface:slot'));
    expect(await answer(second)).toMatchObject({ status: 'retargeted', command: 'view /repo/c.md' });
    expect(frames()[0]).toBe(old);
    expect(ghosted(layerOf(old))).toBe(true);
  });

  it('holds nothing for a preview from the slot\'s own Session, which it never retargets', async () => {
    const toolControl = await mountServingSlot();
    const lookup = Promise.withResolvers<void>();
    const answerLookup = toolControl.getMockImplementation()!;
    toolControl.mockImplementationOnce(async (call) => { await lookup.promise; return answerLookup(call); });
    const respond = await request({ file: 'b.md', preview: true }, 'surface:slot');
    const blurred = ghosted(layerOf(frames()[0]));
    await act(async () => lookup.resolve());
    expect(blurred).toBe(false);
    const result = await answer(respond);
    expect(result.status).toBe('created');
    await startTool(result.surfaceId, result.command);
  });

  it('keeps the first ghost when a preview takes over a committed switch', async () => {
    await mountServingSlot();
    const [old] = frames();
    expect(await answer(await request({ file: 'b.md', preview: true }))).toMatchObject({ status: 'retargeted' });
    await waitUntil(runs('view /repo/b.md'));
    // b.md's viewer has not served: the pane itself now holds only a terminal.
    expect(await answer(await request({ file: 'c.md', preview: true }))).toMatchObject({ status: 'retargeted' });
    await waitUntil(runs('view /repo/c.md'));
    expect(frames()[0]).toBe(old);
    expect(ghosted(layerOf(old))).toBe(true);
    expect(terminalHalf().style.visibility).toBe('hidden');
  });

  it('ends the hold once the slot is kept during its interrupt, before the new slot answers', async () => {
    await mountServingSlot({ holdInterrupt: true });
    const respond = await request({ file: 'b.md', preview: true });
    await waitUntil(() => typed['surface:slot'].length === 1);
    keepByHeader();
    act(() => returnToPrompt('surface:slot'));
    await waitUntil(() => leafCount() === 3);
    const ghostsWhileWaiting = inSlot('.preview-ghost').length;
    const created = newLeaf();
    await startTool(created, 'view /repo/b.md');
    expect(await answer(respond)).toMatchObject({ status: 'created', surfaceId: created });
    expect(ghostsWhileWaiting).toBe(0);
  });

  it('ends the hold once the slot is kept during its lookup, before the new slot answers', async () => {
    const toolControl = await mountServingSlot();
    const lookup = Promise.withResolvers<void>();
    const answerLookup = toolControl.getMockImplementation()!;
    toolControl.mockImplementationOnce(async (call) => { await lookup.promise; return answerLookup(call); });
    const respond = await request({ file: 'b.md', preview: true });
    keepByHeader();
    await act(async () => lookup.resolve());
    await waitUntil(() => leafCount() === 3);
    const ghostsWhileWaiting = inSlot('.preview-ghost').length;
    const created = newLeaf();
    await startTool(created, 'view /repo/b.md');
    expect(await answer(respond)).toMatchObject({ status: 'created', surfaceId: created });
    expect(ghostsWhileWaiting).toBe(0);
  });

  it('shows a terminal-only Tool once its output goes quiet, not on its echo', async () => {
    await mountSlot({ program: ZSH });
    const respond = await request({ file: 'b.md', preview: true });
    expect(terminalHalf().className).toContain('preview-ghost');
    expect(terminalHalf().hasAttribute('inert')).toBe(true);
    expect(await answer(respond)).toMatchObject({ status: 'retargeted' });
    // The shell echoes the line it was typed, its launch included.
    const written = typed['surface:slot'].at(-1)!;
    expect(parseToolLaunchLine(written.slice(0, -1))?.command).toBe('view /repo/b.md');
    act(() => fake.sendOutput('surface:slot', `${written}\n\x1b]2;b.md\x07`));
    await sleep(PREVIEW_OUTPUT_QUIET_MS + 50);
    expect(ghosted(terminalHalf())).toBe(true);
    act(() => fake.sendOutput('surface:slot', '# b\r\n'));
    await sleep(PREVIEW_OUTPUT_QUIET_MS / 2);
    expect(ghosted(terminalHalf())).toBe(true);
    await sleep(PREVIEW_OUTPUT_QUIET_MS);
    expect(ghosted(terminalHalf())).toBe(false);
    expect(terminalHalf().hasAttribute('inert')).toBe(false);
  });

  it('shows the terminal when the new command finishes before serving, so a failure stays visible', async () => {
    await mountServingSlot();
    expect(await answer(await request({ file: 'b.md', preview: true }))).toMatchObject({ status: 'retargeted' });
    await waitUntil(runs('view /repo/b.md'));
    act(() => terminalRegistry.applyTerminalSemanticEvents('surface:slot', [{ type: 'commandFinish', exitCode: 1 }]));
    expect(frames()).toHaveLength(0);
    // The failed run ended the Tool: the slot is the plain terminal showing it
    // (docs/specs/dor-tool.md -> Run end).
    await flush();
    expect(await paramsOf('surface:slot')).toBeUndefined();
    expect(inSlot('[data-testid="terminal-pane"]')).toHaveLength(1);
  });

  it.each([
    ['names the new target at once', null, ['a.md', 'b.md']],
    ['keeps the name a user gave the slot', 'notes', ['notes']],
  ])('%s in its header, one element in one type from start to end', async (_, rename, expected) => {
    // The name once came from the dev-server chip, which the port scan
    // resolves for each new viewer's port only after the switch has ended.
    await mountServingSlot();
    act(() => setDevServerResolution(6006, { paneId: 'surface:slot', fallbackTitle: null }));
    try {
      if (rename) act(() => { terminalRegistry.setTerminalUserTitle('surface:slot', rename); });
      const name = () => inSlot<HTMLElement>('[data-pane-title-for="surface:slot"]')[0];
      const shown = name();
      const typography = shown.className;
      const seen: (string | null)[] = [];
      const sample = () => {
        expect(name()).toBe(shown);
        expect(name().className).toBe(typography);
        if (name().textContent !== seen.at(-1)) seen.push(name().textContent);
      };
      sample();
      const respond = await request({ file: 'b.md', preview: true });
      sample();
      expect(await answer(respond)).toMatchObject({ status: 'retargeted' });
      await waitUntil(runs('view /repo/b.md'));
      sample();
      serve(7007);
      await waitUntil(() => frames().length === 2);
      sample();
      await act(async () => { frames()[1].dispatchEvent(new Event('load')); });
      await harness.flushFrame();
      expect(frames()).toHaveLength(1);
      sample();
      act(() => setDevServerResolution(7007, { paneId: 'surface:slot', fallbackTitle: null }));
      sample();
      expect(seen).toEqual(expected);
    } finally {
      setDevServerResolution(6006, null);
      setDevServerResolution(7007, null);
    }
  });

  it('ends the switch after its fallback when the new view never reports ready', async () => {
    await mountServingSlot();
    const [old] = frames();
    expect(await answer(await request({ file: 'b.md', preview: true }))).toMatchObject({ status: 'retargeted' });
    await sleep(PREVIEW_READY_FALLBACK_MS - 500);
    expect(old.isConnected).toBe(true);
    await sleep(600);
    expect(old.isConnected).toBe(false);
    expect(terminalHalf().style.visibility).toBe('');
  }, 10_000);
});

describe('Tool document navigation', () => {
  it('reports ended when an in-place destination finishes during injection', async () => {
    await mountSlot();
    fake.setInputHandler('surface:slot', data => {
      typed['surface:slot'].push(data);
      if (data === '\x03') returnToPrompt('surface:slot');
      else if (data.endsWith('\r')) {
        reportRunning('surface:slot', data.slice(0, -1));
        terminalRegistry.applyTerminalSemanticEvents('surface:slot', [
          { type: 'commandFinish', exitCode: 0 }, { type: 'promptStart' },
        ]);
      }
    });
    expect(await answer(await request({ file: '/repo/b.md', link: 'current' }, 'surface:slot')))
      .toMatchObject({ status: 'retargeted', commandState: 'ended', surfaceId: 'surface:slot', command: 'view /repo/b.md', cwd: '/repo' });
    expect(typed['surface:slot']).toEqual(['\x03', 'view /repo/b.md\r']);
  });

  it('records no `dor` launch for a page\'s navigation of a built-in viewer', async () => {
    installHost();
    await mountWall([{ id: 'surface:slot', params: viewerParams('a.md', { toolScope: 'builtin', toolName: 'markdown', toolLaunch: { cwd: '/repo' } }) }]);
    shell('surface:a', null); shell('surface:slot', 'view /repo/a.md');
    expect(await answer(await request({ file: '/repo/b.md', link: 'current' }, 'surface:slot')))
      .toMatchObject({ status: 'retargeted', surfaceId: 'surface:slot' });
    expect((await paramsOf('surface:slot'))?.toolTarget).toBe('/repo/b.md');
    // The page chose the file: no `dor` caller launched it.
    expect(await paramsOf('surface:slot')).not.toHaveProperty('toolLaunch');
  });

  it('keeps the payload a departing run writes on the entry it leaves, and hands the next run its state in its first page load', async () => {
    await mountSlot();
    const kept = { state: '{"top":40}' };
    /** Whether each Ctrl+C found the host keeping the run's payload. */
    const keeping: boolean[] = [];
    fake.setInputHandler('surface:slot', data => {
      typed['surface:slot'].push(data);
      if (data === '\x03') {
        keeping.push(isToolStopping('surface:slot'));
        // A run that declared `dehydrate` writes its state as it stops.
        if (getToolAnnounce('surface:slot')?.dehydrate) applyLiveToolEvents('surface:slot', [{ kind: 'toolDehydrate', dehydrate: kept }]);
        returnToPrompt('surface:slot');
      } else if (data.endsWith('\r')) reportRunning('surface:slot', data.slice(0, -1));
    });
    act(() => recordToolAnnounce('surface:slot', { port: 4000, path: '/', name: null, dehydrate: true }));
    await answer(await request({ file: '/repo/b.md', link: 'current', fragment: 'setup' }, 'surface:slot'));
    expect(await handed('surface:slot', 4001)).toEqual({ v: 1, fragment: 'setup' });
    // b.md's run declared nothing: no payload is waited for as it leaves.
    await answer(await request({ history: 'back', link: 'current' }, 'surface:slot'));
    expect(keeping).toEqual([true, false]);
    expect(await handed('surface:slot', 4002)).toEqual({ v: 1, state: { top: 40 } });
    // A navigation that holds nothing hands nothing.
    await answer(await request({ history: 'forward', link: 'current' }, 'surface:slot'));
    expect(await handed('surface:slot', 4003)).toBeNull();
  });

  it('pins an in-place visit and traverses Back/Forward without persisting its history', async () => {
    await mountSlot();
    expect(await answer(await request({ file: '/repo/b.md', link: 'current' }, 'surface:slot')))
      .toMatchObject({ status: 'retargeted', surfaceId: 'surface:slot' });
    expect(await paramsOf('surface:slot')).toMatchObject({ toolTarget: '/repo/b.md' });
    expect((await paramsOf('surface:slot'))?.toolPreview).toBeUndefined();
    expect((await paramsOf('surface:slot'))?.toolHistory).toBeUndefined();
    expect((await paramsOf('surface:slot'))?.toolNavigating).toBeUndefined();
    await answer(await request({ history: 'back', link: 'current' }, 'surface:slot'));
    expect((await paramsOf('surface:slot'))?.toolTarget).toBe('/repo/a.md');
    await answer(await request({ history: 'forward', link: 'current' }, 'surface:slot'));
    expect((await paramsOf('surface:slot'))?.toolTarget).toBe('/repo/b.md');
    expect(leafCount()).toBe(2);
  });
  // A navigating Tool's prompt may be another of cmd, Windows PowerShell, and
  // pwsh than its Session launched: argv with no form all three read alike is
  // placed as an ordinary open instead of typed there.
  it.each(['cmd', 'powershell'] as const)('opens argv a %s source might not read literally elsewhere', async (kind) => {
    installHost();
    await mountWall([{ id: 'surface:slot', params: viewerParams('a.md', { toolPreview: undefined }) }]);
    shell('surface:a', null); shell('surface:slot', 'view /repo/a.md');
    vi.spyOn(terminalRegistry, 'getTerminalShellKind').mockImplementation(id => id === 'surface:slot' ? kind : null);
    const result = await answer(await request({ file: '/repo/$(whoami).md', link: 'current' }, 'surface:slot'));
    expect(result.surfaceId).not.toBe('surface:slot');
    expect(typed['surface:slot']).toEqual([]);
    expect((await paramsOf('surface:slot'))?.toolTarget).toBe('/repo/a.md');
  });

  it('focuses an existing destination without interrupting or extending either history', async () => {
    installHost();
    await mountWall([
      { id: 'surface:slot', params: viewerParams('a.md', { toolPreview: undefined }) },
      { id: 'surface:other', params: viewerParams('b.md', { toolPreview: undefined }) },
    ]);
    shell('surface:a', null); shell('surface:slot', 'view /repo/a.md'); shell('surface:other', 'view /repo/b.md');
    for (const link of ['current', 'new']) {
      expect(await answer(await request({ file: '/repo/b.md', link }, 'surface:slot'))).toMatchObject({ status: 'existing', surfaceId: 'surface:other' });
    }
    expect(typed['surface:slot']).toEqual([]);
    expect(typed['surface:other']).toEqual([]);
    const back = await request({ history: 'back', link: 'current' }, 'surface:slot');
    await waitUntil(() => back.mock.calls.length > 0);
    expect(back.mock.calls[0][0].ok).toBe(false);
  });
  it('a new visit after Back drops the forward branch', async () => {
    await mountSlot();
    await answer(await request({ file: '/repo/b.md', link: 'current' }, 'surface:slot'));
    await answer(await request({ history: 'back', link: 'current' }, 'surface:slot'));
    await answer(await request({ file: '/repo/c.png', link: 'current' }, 'surface:slot'));
    const forward = await request({ history: 'forward', link: 'current' }, 'surface:slot');
    await waitUntil(() => forward.mock.calls.length > 0);
    expect(forward.mock.calls[0][0].ok).toBe(false);
    expect((await paramsOf('surface:slot'))?.toolTarget).toBe('/repo/c.png');
  });
  it('drops a failed link\'s error banner when the slot is retargeted to another file', async () => {
    const toolControl = await mountSlot();
    const answerLookup = toolControl.getMockImplementation()!;
    toolControl.mockImplementation(async call => call.target === '/repo/missing.md' ? { status: 'error', message: 'no rule matches' } as never : answerLookup(call));
    const banner = () => container.querySelector('[data-lath-leaf="surface:slot"] [role="alert"]')?.textContent ?? null;
    const failed = await request({ file: '/repo/missing.md', link: 'current' }, 'surface:slot');
    await waitUntil(() => failed.mock.calls.length > 0);
    await waitUntil(() => banner() !== null);
    expect(banner()).toContain('no rule matches');
    expect(await answer(await request({ file: 'c.md', preview: true }))).toMatchObject({ surfaceId: 'surface:slot' });
    expect((await paramsOf('surface:slot'))?.toolTarget).toBe('/repo/c.md');
    expect(banner()).toBeNull();
  });

  it('answers once when its Workspace starts moving while the slot is interrupted', async () => {
    await mountSlot({ slot: { holdInterrupt: true }, workspaceId: WORKSPACE });
    const respond = await request({ file: '/repo/b.md', link: 'current' }, 'surface:slot');
    await waitUntil(() => typed['surface:slot'].includes('\x03'));
    setWorkspaceTransferPending(WORKSPACE, true);
    try {
      act(() => returnToPrompt('surface:slot'));
      await waitUntil(() => respond.mock.calls.length > 0);
      await flush();
      expect(respond.mock.calls).toEqual([[{ ok: false, error: 'this workspace is transferring' }]]);
    } finally {
      setWorkspaceTransferPending(WORKSPACE, false);
    }
  });

  it('rejects duplicate pending navigation and preserves the source when interruption times out', async () => {
    await mountSlot({ slot: { holdInterrupt: true } });
    const first = await request({ file: '/repo/b.md', link: 'current' }, 'surface:slot');
    const second = await request({ file: '/repo/c.md', link: 'current' }, 'surface:slot');
    await waitUntil(() => second.mock.calls.length > 0);
    expect(second.mock.calls[0][0].ok).toBe(false);
    await waitUntil(() => first.mock.calls.length > 0, PREVIEW_INTERRUPT_GRACE_MS + 1000);
    expect(first.mock.calls[0][0].ok).toBe(false);
    expect((await paramsOf('surface:slot'))?.toolTarget).toBe('/repo/a.md');
  });
});


describe('a terminal link to a page that runs its own script', () => {
  const click = async (file: string, preview = true) => {
    let respond!: ReturnType<typeof vi.fn>;
    await act(async () => { respond = dispatch(SURFACE_CONTROL_METHODS.tool, { cwd: '/repo', file, preview }, 'surface:a', { terminalLink: true }); });
    return respond;
  };
  const asking = (uri: string) => waitUntil(() => getExternalLinkConfirmationSnapshot()?.uri === uri);

  it('waits for the user to confirm its full path, and a cancel runs nothing', async () => {
    await mountSlot();
    const respond = await click('/elsewhere/page.html');
    await asking('/elsewhere/page.html');
    expect(document.body.textContent).toContain('A link in this terminal opens this file');
    await flush();
    expect(typed['surface:slot']).toEqual([]);

    act(() => dialogButton('Cancel').click());
    await waitUntil(() => respond.mock.calls.length > 0);
    expect(respond.mock.calls[0][0]).toMatchObject({ ok: false, error: NAVIGATION_CANCELLED_ERROR });
    expect(typed['surface:slot']).toEqual([]);
    expect((await paramsOf('surface:slot'))?.toolTarget).toBe('/repo/a.md');
  });

  it('opens once confirmed', async () => {
    await mountSlot();
    const respond = await click('/elsewhere/diagram.svg');
    await asking('/elsewhere/diagram.svg');
    act(() => dialogButton('Open file').click());
    expect(await answer(respond)).toMatchObject({ surfaceId: 'surface:slot' });
    expect((await paramsOf('surface:slot'))?.toolTarget).toBe('/elsewhere/diagram.svg');
    // The output named the file, and its directory is the one the shell reports.
    expect(await paramsOf('surface:slot')).not.toHaveProperty('toolLaunch');
  });

  it('asks of the resolved target, not the name printed', async () => {
    const toolControl = await mountSlot();
    const answerLookup = toolControl.getMockImplementation()!;
    toolControl.mockImplementation(async call => answerLookup(call.target === 'notes.md' ? { ...call, target: '/elsewhere/page.html' } : call));
    await click('notes.md');
    await asking('/elsewhere/page.html');
  });

  it('keeps one question through a double-click, the pin replacing the preview', async () => {
    await mountSlot();
    const preview = await click('/elsewhere/page.html');
    await asking('/elsewhere/page.html');
    const pin = await click('/elsewhere/page.html', false);
    await waitUntil(() => preview.mock.calls.length > 0);
    expect(preview.mock.calls[0][0]).toMatchObject({ ok: false, error: NAVIGATION_CANCELLED_ERROR });
    await asking('/elsewhere/page.html');
    act(() => dialogButton('Open file').click());
    await answer(pin);
  });

  it('withdraws the question when a newer preview supersedes it', async () => {
    await mountSlot();
    const stale = await click('/elsewhere/page.html');
    await asking('/elsewhere/page.html');
    await click('/repo/b.md');
    await waitUntil(() => stale.mock.calls.length > 0);
    expect(getExternalLinkConfirmationSnapshot()).toBeNull();
  });

  it('opens an inert target on the click alone', async () => {
    await mountSlot();
    expect(await answer(await click('/elsewhere/notes.md'))).toMatchObject({ surfaceId: 'surface:slot' });
    expect(getExternalLinkConfirmationSnapshot()).toBeNull();
  });

  it('does not ask for an open that is not a link click, nor take a request\'s word that it is', async () => {
    await mountSlot();
    await answer(await request({ file: '/elsewhere/page.html', terminalLink: true }));
    expect(getExternalLinkConfirmationSnapshot()).toBeNull();
  });
});

describe('a document link to a page that runs its own script', () => {
  /** The Tool in `surface:slot` follows a document link, as its OSC 367 `open`. */
  const follow = (path: string, trusted = false) => act(async () => applyLiveToolEvents('surface:slot',
    [{ kind: 'toolOpen', open: { path, place: 'self', trusted } }]));

  it('waits for the user to confirm its full path in host UI, and a cancel runs nothing', async () => {
    await mountSlot();
    await follow('/elsewhere/page.html');
    await waitUntil(() => getExternalLinkConfirmationSnapshot() !== null);
    expect(getExternalLinkConfirmationSnapshot()?.uri).toBe('/elsewhere/page.html');
    expect(document.body.textContent).toContain('/elsewhere/page.html');
    await flush();
    expect(typed['surface:slot']).toEqual([]);
    expect((await paramsOf('surface:slot'))?.toolTarget).toBe('/repo/a.md');

    act(() => dialogButton('Cancel').click());
    await flush();
    expect(typed['surface:slot']).toEqual([]);
    expect((await paramsOf('surface:slot'))?.toolTarget).toBe('/repo/a.md');

    await follow('/elsewhere/page.html');
    await waitUntil(() => getExternalLinkConfirmationSnapshot() !== null);
    act(() => dialogButton('Open file').click());
    await untilTarget('/elsewhere/page.html');
  });

  it('asks for a trusted open too, from a Tool that shows a file rather than a folder to pick from', async () => {
    await mountSlot();
    await follow('/elsewhere/page.html', true);
    await waitUntil(() => getExternalLinkConfirmationSnapshot()?.uri === '/elsewhere/page.html');
    act(() => dialogButton('Open file').click());
    await untilTarget('/elsewhere/page.html');
  });

  it('opens an inert target on the click alone, and asks again on Forward to the page', async () => {
    await mountSlot();
    await follow('/elsewhere/notes.md');
    await untilTarget('/elsewhere/notes.md');
    expect(getExternalLinkConfirmationSnapshot()).toBeNull();
    await follow('/elsewhere/diagram.svg');
    await waitUntil(() => getExternalLinkConfirmationSnapshot() !== null);
    act(() => dialogButton('Open file').click());
    await untilTarget('/elsewhere/diagram.svg');
    await answer(await request({ history: 'back', link: 'current' }, 'surface:slot'));
    expect(getExternalLinkConfirmationSnapshot()).toBeNull();
    const forward = await request({ history: 'forward', link: 'current' }, 'surface:slot');
    await waitUntil(() => getExternalLinkConfirmationSnapshot()?.uri === '/elsewhere/diagram.svg');
    act(() => clearExternalLinkConfirmation());
    await waitUntil(() => forward.mock.calls.length > 0);
    expect(forward.mock.calls[0][0]).toMatchObject({ ok: false, error: 'Navigation cancelled.' });
    expect((await paramsOf('surface:slot'))?.toolTarget).toBe('/elsewhere/notes.md');
  });

  it('holds no other launch while the dialog waits, and still opens once confirmed', async () => {
    await mountSlot();
    await follow('/elsewhere/page.html');
    await waitUntil(() => getExternalLinkConfirmationSnapshot() !== null);
    expect(await answer(await request({ file: '/repo/c.md' }))).toMatchObject({ status: 'created' });
    expect(getExternalLinkConfirmationSnapshot()?.uri).toBe('/elsewhere/page.html');
    await startTool(newLeaf(), 'view /repo/c.md');
    act(() => dialogButton('Open file').click());
    await untilTarget('/elsewhere/page.html');
  });
});

it('document navigation Cancel keeps the draft and history; Discard permits replacement', async () => {
  await mountSlot();
  recordToolDirty('surface:slot', true);
  const cancelled = await request({ file: '/repo/b.md', link: 'current' }, 'surface:slot');
  await waitUntil(() => getEditorClosePrompt() !== null);
  expect(typed['surface:slot']).toEqual([]);
  await act(async () => decideEditorClose('cancel'));
  await waitUntil(() => cancelled.mock.calls.length > 0);
  expect(cancelled.mock.calls[0][0].ok).toBe(false);
  expect((await paramsOf('surface:slot'))?.toolTarget).toBe('/repo/a.md');
  const discarded = await request({ file: '/repo/b.md', link: 'current' }, 'surface:slot');
  await waitUntil(() => getEditorClosePrompt() !== null);
  await act(async () => decideEditorClose('discard'));
  expect(await answer(discarded)).toMatchObject({ status: 'retargeted', surfaceId: 'surface:slot' });
});

it('holds no other launch while asking to discard edits, and focuses a destination it placed meanwhile', async () => {
  await mountSlot();
  recordToolDirty('surface:slot', true);
  const navigation = await request({ file: '/repo/b.md', link: 'current' }, 'surface:slot');
  await waitUntil(() => getEditorClosePrompt() !== null);
  const opened = await answer(await request({ file: '/repo/b.md' }));
  expect(opened).toMatchObject({ status: 'created' });
  expect(getEditorClosePrompt()).not.toBeNull();
  await startTool(opened.surfaceId, 'view /repo/b.md');
  await act(async () => decideEditorClose('discard'));
  expect(await answer(navigation)).toMatchObject({ status: 'existing', surfaceId: opened.surfaceId });
  expect(typed['surface:slot']).toEqual([]);
  expect((await paramsOf('surface:slot'))?.toolTarget).toBe('/repo/a.md');
});

it.each([
  { scope: 'user', name: 'viewer', handler: 'viewer' },
  { scope: 'builtin', name: 'markdown', handler: 'builtin:markdown' },
])('Back resolves the original $scope handler through open dispatch in its original lookup directory', async ({ scope, name, handler }) => {
  const host = installHost();
  await mountWall([{ id: 'surface:slot', params: viewerParams('docs/a.md', { toolPreview: undefined, toolScope: scope, toolName: name }) }]);
  shell('surface:a', null); shell('surface:slot', 'view /repo/docs/a.md');
  await answer(await request({ file: '/repo/docs/b.md', link: 'current' }, 'surface:slot'));
  expect(host).toHaveBeenLastCalledWith(expect.objectContaining({ op: 'open', cwd: '/repo/docs' }));
  await answer(await request({ history: 'back', link: 'current' }, 'surface:slot'));
  expect(host).toHaveBeenLastCalledWith(expect.objectContaining({ op: 'open', target: '/repo/docs/a.md', cwd: '/repo', tool: handler }));
});

describe('Back to a project Tool, through the real Tool host', () => {
  let dir = '';
  let project = '';
  let a = '';
  let b = '';
  /** A host reading the fixture's user file; granted the project unless `ungranted`. */
  async function useHost(options: { ungranted?: boolean } = {}) {
    const host = createToolHost({ userConfigPath: join(dir, 'user', 'dormouse.yml') });
    if (!options.ungranted) await host.handle({ op: 'trust', kind: 'folder', projectRoot: project });
    const toolControl = vi.fn((request: ToolHostRequest) => host.handle(request));
    Object.assign(fake, { toolControl });
    return toolControl;
  }

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'dor-tool-back-')));
    project = join(dir, 'project');
    a = join(project, 'a.md');
    b = join(project, 'b.md');
    await mkdir(join(dir, 'user'));
    await mkdir(project);
    // The user file declares a same-named Tool, which Back must never run.
    await writeFile(join(dir, 'user', 'dormouse.yml'), "tools:\n  view:\n    run: [userview, $TARGET]\nopen:\n  - {match: '*.md', tool: view}\n");
    await writeFile(join(project, 'dormouse.yml'), 'tools:\n  view:\n    run: [view, $TARGET]\n');
    await writeFile(a, '# a');
    await writeFile(b, '# b');
    await useHost();
    await mountWall([{ id: 'surface:tool', params: {
      surfaceType: 'tool', command: `view ${quotePosixArg(a)}`, toolArgv: ['view', a], cwd: project, toolName: 'view',
      toolRender: 'iframe', toolPort: 'announced', toolTarget: a, toolOrigin: { file: join(project, 'dormouse.yml') },
    } }]);
    shell('surface:a', null);
    shell('surface:tool', `view ${quotePosixArg(a)}`);
    // A link in the project Tool's document goes through open dispatch.
    expect(await answer(await request({ file: b, link: 'current' }, 'surface:tool'))).toMatchObject({ status: 'retargeted' });
    expect(typed['surface:tool']).toEqual(['\x03', `userview ${quotePosixArg(b)}\r`]);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const back = () => request({ history: 'back', link: 'current' }, 'surface:tool');

  it('re-runs the project Tool by name from its lookup directory, never the same-named user Tool', async () => {
    const toolControl = await useHost();
    expect(await answer(await back())).toMatchObject({ status: 'retargeted', surfaceId: 'surface:tool' });
    expect(toolControl).toHaveBeenCalledWith({ op: 'lookup', name: 'view', cwd: project, args: [a], global: false });
    expect(typed['surface:tool'].slice(2)).toEqual(['\x03', `view ${quotePosixArg(a)}\r`]);
    const params = await paramsOf('surface:tool');
    expect(params).toMatchObject({ toolName: 'view', toolTarget: a, toolArgv: ['view', a] });
    expect(params).not.toHaveProperty('toolScope');
    // The entry Back revisited keeps its scope for the next traversal.
    expect(await answer(await request({ history: 'forward', link: 'current' }, 'surface:tool'))).toMatchObject({ status: 'retargeted' });
    expect(await answer(await back())).toMatchObject({ status: 'retargeted' });
    expect(typed['surface:tool'].slice(-1)).toEqual([`view ${quotePosixArg(a)}\r`]);
  });

  it.each<[string, () => Promise<void>, string]>([
    ['its project lost its grant', async () => { await useHost({ ungranted: true }); }, 'not approved'],
    ['its project file no longer declares it', async () => { await writeFile(join(project, 'dormouse.yml'), 'tools:\n  other:\n    run: [other]\n'); }, "no project Tool 'view'"],
    // Still the project Tool, but with no target: it would otherwise be placed
    // as an ordinary launch of `view <a>` in a new pane.
    ['its Tool now takes $ARGS', async () => { await writeFile(join(project, 'dormouse.yml'), 'tools:\n  view:\n    run: [view, $ARGS]\n'); }, "'view' no longer takes a file"],
    ['its Tool now takes neither token', async () => { await writeFile(join(project, 'dormouse.yml'), 'tools:\n  view:\n    run: [view]\n'); }, "'view' no longer takes a file"],
    ...(process.platform === 'win32' ? [] : [['its document now resolves elsewhere', async () => {
      await writeFile(join(project, 'c.md'), '# c');
      await rm(a);
      await symlink(join(project, 'c.md'), a);
    }, 'a.md now resolves to'] as [string, () => Promise<void>, string]]),
  ])('fails on the source when %s, leaving its location and history', async (_, change, error) => {
    await change();
    const failed = await back();
    await waitUntil(() => failed.mock.calls.length > 0);
    expect(failed.mock.calls[0][0]).toMatchObject({ ok: false, error: expect.stringContaining(error) });
    expect(typed['surface:tool']).toHaveLength(2);
    expect(leafCount()).toBe(2);
    expect(container.textContent).not.toContain('Always allow');
    await waitUntil(() => !!container.querySelector('[data-lath-leaf="surface:tool"] [role="alert"]')?.textContent?.includes(error));
    const params = await paramsOf('surface:tool');
    expect(params).toMatchObject({ toolTarget: b });
    expect(params).not.toHaveProperty('toolPending');
    // The history is intact: once the project is back, so is Back.
    await writeFile(join(project, 'dormouse.yml'), 'tools:\n  view:\n    run: [view, $TARGET]\n');
    await rm(a);
    await writeFile(a, '# a');
    await useHost();
    expect(await answer(await back())).toMatchObject({ status: 'retargeted' });
    expect((await paramsOf('surface:tool'))?.toolTarget).toBe(a);
  });

  it.skipIf(process.platform === 'win32')('fails Forward through open dispatch when its document now resolves elsewhere', async () => {
    expect(await answer(await back())).toMatchObject({ status: 'retargeted' });
    await writeFile(join(project, 'c.md'), '# c');
    await rm(b);
    await symlink(join(project, 'c.md'), b);
    const failed = await request({ history: 'forward', link: 'current' }, 'surface:tool');
    await waitUntil(() => failed.mock.calls.length > 0);
    expect(failed.mock.calls[0][0]).toEqual({ ok: false, error: `${b} now resolves to ${join(project, 'c.md')}` });
    expect(typed['surface:tool']).toHaveLength(4);
    expect(leafCount()).toBe(2);
    expect((await paramsOf('surface:tool'))?.toolTarget).toBe(a);
  });
});

describe('dor open with cmd selected', () => {
  /** A cmd Session, which reports nothing: the host learns its prompt from its output. */
  const cmdShell = (id: string) => shell(id, null, { holdStart: true }, CMD);
  /** The command `data` runs as cmd's keyed line, else null. */
  const cmdCommand = (data: string | undefined) => {
    const read = data === undefined ? null : parseToolLaunchLine(data.slice(0, -1));
    return read && data === `${toolLaunchLine('cmd', read.launch, read.command)}\r` ? read.command : null;
  };
  beforeEach(() => { heldPanes = true; });
  /** `line` typed at `id`'s cmd prompt, as its keystrokes read. */
  const typeAt = (id: string, line: string) => act(() => terminalRegistry.applyTerminalSemanticEvents(id, [
    { type: 'commandLine', commandLine: line }, { type: 'commandStart', source: 'user_input' },
  ]));

  it('types cmd\'s keyed line at its learned prompt, in a fresh pane and in a caller its prompt places, and sees the run end at the next', async () => {
    vi.spyOn(terminalRegistry, 'getDefaultShellOpts').mockReturnValue({ shell: CMD });
    installHost();
    await mountWall([]);
    cmdShell('surface:a');
    prompt('surface:a');
    const fresh = await request({ file: 'a.md', cwd: 'C:\\repo' });
    await waitUntil(() => leafCount() === 2);
    const created = newLeaf();
    cmdShell(created);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
    // Nothing is typed, or answered, before its prompt.
    expect([typed[created], fresh.mock.calls]).toEqual([[], []]);
    prompt(created);
    expect(await answer(fresh)).toMatchObject({ status: 'created', surfaceId: created, command: 'view /repo/a.md' });
    expect([typed[created].length, cmdCommand(typed[created][0])]).toEqual([1, 'view /repo/a.md']);

    typeAt('surface:a', 'dor open b.md');
    expect(await answer(await request({ file: 'b.md', cwd: 'C:\\repo' }))).toMatchObject({ status: 'takeover', surfaceId: 'surface:a' });
    prompt('surface:a');
    await waitUntil(() => typed['surface:a'].length > 0);
    expect(cmdCommand(typed['surface:a'][0])).toBe('view /repo/b.md');
    await waitUntil(() => terminalRegistry.getTerminalPaneState('surface:a').currentCommand?.rawCommandLine === 'view /repo/b.md');
    expect((await paramsOf('surface:a'))?.surfaceType).toBe('tool');
    prompt('surface:a');
    expect(terminalRegistry.getTerminalPaneState('surface:a').currentCommand).toBeNull();
  });

  /** `id`'s cmd, running its Tool, as a host-created Surface's would. */
  async function cmdTool(id: string) {
    vi.spyOn(terminalRegistry, 'getDefaultShellOpts').mockReturnValue({ shell: CMD });
    installHost();
    await mountWall([{ id, params: viewerParams('a.md') }]);
    shell('surface:a', null);
    cmdShell(id);
    prompt(id);
    typeAt(id, 'view /repo/a.md');
  }
  /** What the slot's shell is sent once a fresh cmd answers its prompt. */
  async function respawned(id: string, spawned: (string | undefined)[]) {
    await waitUntil(() => spawned.length === 1);
    expect(spawned).toEqual([CMD]);
    // The new shell has not answered yet: nothing is typed into its startup.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(typed[id]).toEqual([]);
    prompt(id);
    await waitUntil(() => typed[id].length > 0);
  }
  const spawnsOf = (id: string) => {
    const spawned: (string | undefined)[] = [];
    const spawn = fake.spawnPty.bind(fake);
    vi.spyOn(fake, 'spawnPty').mockImplementation((spawnedId, options) => {
      if (spawnedId === id) spawned.push(options?.shell);
      spawn(spawnedId, options);
    });
    return spawned;
  };

  it('retargets a cmd slot in place through a fresh shell, never Ctrl+C', async () => {
    await cmdTool('surface:slot');
    const spawned = spawnsOf('surface:slot');
    const respond = await request({ file: 'b.md', preview: true });
    await respawned('surface:slot', spawned);
    expect([typed['surface:slot'].length, cmdCommand(typed['surface:slot'][0])]).toEqual([1, 'view /repo/b.md']);
    expect(await answer(respond)).toMatchObject({ status: 'retargeted', surfaceId: 'surface:slot', command: 'view /repo/b.md' });
    expect(leafCount()).toBe(2);
    expect(await paramsOf('surface:slot')).toMatchObject({ toolPreview: true, toolTarget: '/repo/b.md' });
  });

  it('ends a respawned cmd slot\'s designation with its run when nothing replaces it', async () => {
    await cmdTool('surface:slot');
    const spawned = spawnsOf('surface:slot');
    const respond = await request({ file: 'b.md', preview: true });
    await waitUntil(() => spawned.length === 1);
    act(() => terminalRegistry.writeUserInput('surface:slot', 'l'));
    prompt('surface:slot');
    await waitUntil(() => respond.mock.calls.length > 0);
    expect(respond.mock.calls[0][0]).toMatchObject({ ok: false });
    await flush();
    expect((await saved()).lathLayout.leafMeta['surface:slot']).toMatchObject({ component: 'terminal' });
    expect(typed['surface:slot']).toEqual(['l']);
  });

  it('navigates a cmd Tool in place through a fresh shell, keeping its history', async () => {
    await cmdTool('surface:slot');
    const spawned = spawnsOf('surface:slot');
    const respond = await request({ file: '/repo/b.md', link: 'current' }, 'surface:slot');
    await respawned('surface:slot', spawned);
    expect([typed['surface:slot'].length, cmdCommand(typed['surface:slot'][0])]).toEqual([1, 'view /repo/b.md']);
    expect(await answer(respond)).toMatchObject({ status: 'retargeted', surfaceId: 'surface:slot' });
    expect(leafCount()).toBe(2);
    typed['surface:slot'] = [];
    const back = await request({ history: 'back', link: 'current' }, 'surface:slot');
    await waitUntil(() => spawned.length === 2);
    prompt('surface:slot');
    await waitUntil(() => typed['surface:slot'].length > 0);
    expect(cmdCommand(typed['surface:slot'][0])).toBe('view /repo/a.md');
    expect(await answer(back)).toMatchObject({ status: 'retargeted', surfaceId: 'surface:slot' });
  });

  it('waits for no dehydrate from a cmd Tool it replaces rather than interrupts', async () => {
    await cmdTool('surface:slot');
    act(() => recordToolAnnounce('surface:slot', { port: 7007, path: '/view', name: null, dehydrate: true }));
    const stop = vi.spyOn(toolReapStore, 'beginToolStop');
    const spawned = spawnsOf('surface:slot');
    const respond = await request({ file: '/repo/b.md', link: 'current' }, 'surface:slot');
    await respawned('surface:slot', spawned);
    expect(await answer(respond)).toMatchObject({ status: 'retargeted', surfaceId: 'surface:slot' });
    expect(stop).not.toHaveBeenCalled();
  });

  it('opens a cmd takeover\'s in-place navigation beside it, interrupting nothing', async () => {
    installHost();
    await mountWall([{ id: 'surface:slot', params: { ...viewerParams('a.md'), toolSharesCallerShell: true } }]);
    shell('surface:a', null);
    cmdShell('surface:slot');
    prompt('surface:slot');
    typeAt('surface:slot', 'view /repo/a.md');
    const spawned = spawnsOf('surface:slot');
    const respond = await request({ file: '/repo/b.md', link: 'current' }, 'surface:slot');
    await waitUntil(() => leafCount() === 3);
    shell(newLeaf(), null);
    expect(await answer(respond)).toMatchObject({ status: 'created', command: 'view /repo/b.md' });
    expect([typed['surface:slot'], spawned]).toEqual([[], []]);
  });
});

it('keeps what a takeover\'s run announces as its line is written, as a shell that runs it at once does', async () => {
  installHost();
  await mountWall([]);
  shell('surface:a', 'dor open a.md', { holdStart: true });
  fake.setInputHandler('surface:a', data => {
    typed['surface:a'].push(data);
    reportRunning('surface:a', 'view /repo/a.md');
    recordToolAnnounce('surface:a', { port: 7007, path: '/view', name: null, dehydrate: false });
  });
  expect(await answer(await request({ file: 'a.md' }))).toMatchObject({ status: 'takeover', surfaceId: 'surface:a' });
  act(() => returnToPrompt('surface:a'));
  await waitUntil(() => typed['surface:a'].length > 0);
  await flush();
  expect(getToolAnnounce('surface:a')).toMatchObject({ port: 7007 });
});

it('types no takeover into a caller typed into during its lookup', async () => {
  const toolControl = installHost();
  await mountWall([]);
  shell('surface:a', 'dor open a.md', { holdStart: true });
  const lookup = toolControl.getMockImplementation()!;
  toolControl.mockImplementationOnce(async request => { terminalRegistry.writeUserInput('surface:a', 'l'); return lookup(request); });
  expect(await answer(await request({ file: 'a.md' }))).toMatchObject({ status: 'takeover', surfaceId: 'surface:a' });
  act(() => returnToPrompt('surface:a'));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
  expect(typed['surface:a']).toEqual(['l']);
  expect((await paramsOf('surface:a'))?.surfaceType).not.toBe('tool');
});

describe('a Tool launch its mint refuses', () => {
  it('closes a fresh pane, never answering created', async () => {
    heldPanes = true;
    installHost();
    await mountWall([]);
    shell('surface:a', 'claude');
    const mint = vi.spyOn(fake, 'mintToolLaunch').mockResolvedValueOnce(null);
    const respond = await request({ file: 'a.md' });
    await waitUntil(() => leafCount() === 2);
    const created = newLeaf();
    shell(created, null, { holdStart: true });
    act(() => terminalRegistry.applyTerminalSemanticEvents(created, [{ type: 'promptStart' }]));
    await waitUntil(() => respond.mock.calls.length > 0);
    expect([mint.mock.calls.length, respond.mock.calls[0][0].ok, typed[created]]).toEqual([1, false, []]);
    await waitUntil(() => leafCount() === 1);
  });

  it('leaves the user a fresh pane or ensure split they typed into before its launch prompt, a plain terminal', async () => {
    heldPanes = true;
    installHost();
    await mountWall([]);
    shell('surface:a', 'claude');
    const kept = ['surface:a'];
    for (const launch of [() => request({ file: 'a.md' }), async () => {
      let respond!: ReturnType<typeof vi.fn>;
      await act(async () => { respond = dispatch(SURFACE_CONTROL_METHODS.ensure, { command: ['pnpm', 'dev'], cwd: '/repo' }); });
      return respond;
    }]) {
      const respond = await launch();
      await waitUntil(() => leafCount() === kept.length + 1);
      const created = Array.from(container.querySelectorAll('[data-lath-leaf]'), leaf => leaf.getAttribute('data-lath-leaf')!).find(id => !kept.includes(id))!;
      kept.push(created);
      shell(created, null, { holdStart: true });
      terminalRegistry.writeUserInput(created, 'l');
      act(() => terminalRegistry.applyTerminalSemanticEvents(created, [{ type: 'promptStart' }]));
      await waitUntil(() => respond.mock.calls.length > 0);
      expect([respond.mock.calls[0][0].ok, typed[created]]).toEqual([false, ['l']]);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
      expect([leafCount(), ((await listRow(created)) as { kind?: string } | undefined)?.kind]).toEqual([kept.length, 'terminal']);
    }
    // The ensure it failed matches nothing: its retry opens a split of its own.
    await act(async () => { dispatch(SURFACE_CONTROL_METHODS.ensure, { command: ['pnpm', 'dev'], cwd: '/repo' }); });
    await waitUntil(() => leafCount() === kept.length + 1);
  });

  it('leaves the user an ensure split they type into while it closes', async () => {
    heldPanes = true;
    await mountWall([]);
    shell('surface:a', null);
    vi.spyOn(fake, 'mintToolLaunch').mockResolvedValueOnce(null);
    let respond!: ReturnType<typeof vi.fn>;
    await act(async () => { respond = dispatch(SURFACE_CONTROL_METHODS.ensure, { command: ['pnpm', 'dev'], cwd: '/repo' }); });
    await waitUntil(() => leafCount() === 2);
    const created = newLeaf();
    // The close waits on the aux terminal's busy check; the user types meanwhile.
    const aux: auxTerminals.AuxTerminal = { id: 'surface:aux', parentId: created };
    vi.spyOn(auxTerminals, 'getAux').mockImplementation(id => (id === created ? aux : undefined));
    vi.spyOn(auxTerminals, 'auxHasWork').mockImplementation(async () => { terminalRegistry.writeUserInput(created, 'l'); return false; });
    shell(created, null, { holdStart: true });
    act(() => terminalRegistry.applyTerminalSemanticEvents(created, [{ type: 'promptStart' }]));
    await waitUntil(() => respond.mock.calls.length > 0);
    expect(respond.mock.calls[0][0]).toMatchObject({ ok: false, error: expect.stringContaining('took input') });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
    expect(leafCount()).toBe(2);
  });

  it('fails an ensure it never typed, its mint refused or its shell cmd, staging no launch of its own', async () => {
    heldPanes = true;
    await mountWall([]);
    shell('surface:a', null);
    const ensure = async (program?: string) => {
      let respond!: ReturnType<typeof vi.fn>;
      await act(async () => { respond = dispatch(SURFACE_CONTROL_METHODS.ensure, { command: ['pnpm', 'dev'], cwd: '/repo' }); });
      await waitUntil(() => leafCount() === 2);
      const created = newLeaf();
      expect(pendingShellOpts.get(created)?.command).toBeUndefined();
      shell(created, null, { holdStart: true }, program);
      if (program) prompt(created);
      await waitUntil(() => respond.mock.calls.length > 0);
      expect([respond.mock.calls[0][0].ok, typed[created]]).toEqual([false, []]);
      await waitUntil(() => leafCount() === 1);
    };
    vi.spyOn(fake, 'mintToolLaunch').mockResolvedValueOnce(null);
    await ensure();
    await ensure(CMD);
  });

  it('leaves a caller it would take over a plain terminal', async () => {
    installHost();
    await mountWall([]);
    shell('surface:a', 'dor open a.md', { holdStart: true });
    const mint = vi.spyOn(fake, 'mintToolLaunch').mockResolvedValueOnce(null);
    expect(await answer(await request({ file: 'a.md' }))).toMatchObject({ status: 'takeover', surfaceId: 'surface:a' });
    act(() => returnToPrompt('surface:a'));
    await waitUntil(() => mint.mock.calls.length === 1);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
    expect(typed['surface:a']).toEqual([]);
    expect((await paramsOf('surface:a'))?.surfaceType).not.toBe('tool');
  });
});

describe('keyed preview slots', () => {
  /** The user host: `pridm <pr>` is a named Tool keyed on its arguments, its
   *  arguments standing for its target; files open in the viewer. */
  function installKeyedHost() {
    const toolControl = vi.fn(async (request: { op: string; target?: string; tool?: string; name?: string; args?: string[] }): Promise<ToolControlResult> =>
      request.op === 'open' ? openLookup(request.target!, request.tool) : {
        status: 'ok' as const, scope: 'user' as const, projectRoot: '/repo', path: '/config/dormouse.yml', name: 'pridm',
        run: ['pridm', ...request.args!], key: ['/repo', ...request.args!], render: 'iframe' as const, port: 'announced' as const, warnings: [],
      });
    Object.assign(fake, { toolControl });
    return toolControl;
  }
  /** A pridm Tool's params for `pr`, marked with `key` unless it is undefined. */
  const pridmParams = (pr: string, key?: string) => ({
    surfaceType: 'tool', command: `pridm ${pr}`, toolArgv: ['pridm', pr], cwd: '/repo', toolName: 'pridm', toolScope: 'user',
    toolRender: 'iframe', toolPort: 'announced', toolKey: ['pridm', '/repo', pr], ...(key !== undefined ? { toolPreview: key } : {}),
  });
  const preview = (pr: string, slot?: string) => ({ name: 'pridm', args: [pr], preview: true, focus: false, ...(slot ? { slot } : {}) });

  it('keeps one slot per key beside the unkeyed slot, each retargeted only by its own key\'s previews', async () => {
    await mountSlot();
    installKeyedHost();
    const a = await answer(await request(preview('1', 'a')));
    expect(a.status).toBe('created');
    await startTool(a.surfaceId, 'pridm 1');
    const b = await answer(await request(preview('2', 'b')));
    expect(b.status).toBe('created');
    await startTool(b.surfaceId, 'pridm 2');
    expect(new Set([a.surfaceId, b.surfaceId, 'surface:slot']).size).toBe(3);
    expect(await paramsOf(a.surfaceId)).toMatchObject({ toolPreview: 'a' });
    expect(await paramsOf(b.surfaceId)).toMatchObject({ toolPreview: 'b' });
    expect(await paramsOf('surface:slot')).toMatchObject({ toolPreview: true });

    // A second preview of key a retargets a's slot alone.
    expect(await answer(await request(preview('3', 'a')))).toMatchObject({ status: 'retargeted', surfaceId: a.surfaceId });
    expect(typed[a.surfaceId].slice(-2)).toEqual(['\x03', 'pridm 3\r']);
    expect(await paramsOf(a.surfaceId)).toMatchObject({ command: 'pridm 3', toolPreview: 'a' });
    // An unkeyed preview still uses its own slot.
    expect(await answer(await request({ file: 'b.md', preview: true, focus: false }))).toMatchObject({ status: 'retargeted', surfaceId: 'surface:slot' });
    expect(typed['surface:slot']).toEqual(['\x03', 'view /repo/b.md\r']);
    expect(typed[b.surfaceId].filter(input => input === '\x03')).toEqual([]);
    expect(leafCount()).toBe(4);
    for (const id of [a.surfaceId, b.surfaceId, 'surface:slot']) expect(await listRow(id)).toMatchObject({ preview: true });
    expect(focusOf('surface:a')).toBe('true');
  });

  it('retargets a keyed slot from its own Session, answering before the interrupt that ends the dor asking', async () => {
    installKeyedHost();
    await mountWall([{ id: 'surface:k', params: pridmParams('1', 'k'), title: 'pridm' }]);
    shell('surface:a', null);
    shell('surface:k', 'pridm 1');
    const typedAtAnswer: string[][] = [];
    const respond = vi.fn(() => { typedAtAnswer.push([...typed['surface:k']]); });
    await act(async () => {
      window.dispatchEvent(new CustomEvent('dormouse:control-request', { detail: {
        requestId: crypto.randomUUID(), method: SURFACE_CONTROL_METHODS.tool, surfaceId: 'surface:k',
        params: { cwd: '/repo', ...preview('2', 'k') }, signal: requests.signal, respond,
      } }));
    });
    expect(await answer(respond)).toMatchObject({ status: 'retargeted', surfaceId: 'surface:k', command: 'pridm 2' });
    expect(typedAtAnswer).toEqual([[]]);
    await waitUntil(() => terminalRegistry.getTerminalPaneState('surface:k').currentCommand?.rawCommandLine === 'pridm 2');
    expect(typed['surface:k']).toEqual(['\x03', 'pridm 2\r']);
    expect(await paramsOf('surface:k')).toMatchObject({ command: 'pridm 2', toolPreview: 'k' });
    expect(leafCount()).toBe(2);
    expect(respond).toHaveBeenCalledTimes(1);
    expect(focusOf('surface:a')).toBe('true');
  });

  it('types a keyed slot\'s interrupted viewer again without waiting on another key\'s open dialog', async () => {
    installHost();
    await mountWall([{ id: 'surface:slot', params: viewerParams('a.md', { toolPreview: 'a' }) }, { id: 'surface:c', params: viewerParams('c.md', { toolPreview: undefined }) }]);
    shell('surface:a', null);
    shell('surface:slot', 'view /repo/a.md');
    shell('surface:c', 'view /repo/c.md');
    // An unkeyed preview held on the script question, the launch queue released.
    const held = dispatch(SURFACE_CONTROL_METHODS.tool, { file: 'page.html', preview: true, cwd: '/repo' }, 'surface:a', { terminalLink: true });
    await waitUntil(() => getExternalLinkConfirmationSnapshot()?.uri === '/repo/page.html');
    const minted = Promise.withResolvers<MintedLaunch | null>();
    const mint = vi.spyOn(fake, 'mintToolLaunch').mockImplementationOnce(() => minted.promise);
    const first = await request({ file: 'b.md', preview: true, slot: 'a' });
    await waitUntil(() => mint.mock.calls.length === 1);
    // A newer preview of key a reveals the pinned c.md: nothing replaces a.md.
    const second = await request({ file: 'c.md', preview: true, slot: 'a' });
    await act(async () => minted.resolve({ launch: '0123456789abcdef0123456789abcdef' }));
    expect(await answer(first)).toMatchObject({ status: 'superseded', surfaceId: 'surface:slot' });
    expect(await answer(second)).toMatchObject({ surfaceId: 'surface:c' });
    await waitUntil(() => typed['surface:slot'].length === 2);
    expect(typed['surface:slot']).toEqual(['\x03', 'view /repo/a.md\r']);
    expect(held).not.toHaveBeenCalled();
    act(() => dialogButton('Cancel').click());
    await waitUntil(() => held.mock.calls.length > 0);
  });

  it('lets a preview supersede only its own key\'s', async () => {
    installKeyedHost();
    await mountWall([{ id: 'surface:k', params: pridmParams('1', 'k'), title: 'pridm' }, { id: 'surface:j', params: pridmParams('5', 'j'), title: 'pridm' }]);
    shell('surface:a', null);
    shell('surface:k', 'pridm 1');
    shell('surface:j', 'pridm 5');
    let first!: ReturnType<typeof vi.fn>, other!: ReturnType<typeof vi.fn>, newest!: ReturnType<typeof vi.fn>;
    await act(async () => {
      first = dispatchTool(preview('2', 'k'));
      other = dispatchTool(preview('6', 'j'));
      newest = dispatchTool(preview('3', 'k'));
    });
    expect(await answer(first)).toMatchObject({ status: 'superseded', surfaceId: 'surface:k' });
    expect(await answer(other)).toMatchObject({ status: 'retargeted', surfaceId: 'surface:j', command: 'pridm 6' });
    expect(await answer(newest)).toMatchObject({ status: 'retargeted', surfaceId: 'surface:k', command: 'pridm 3' });
  });

  it('pins a keyed slot by a launch of its Tool and arguments, whatever key it names', async () => {
    installKeyedHost();
    await mountWall([{ id: 'surface:k', params: pridmParams('1', 'k'), title: 'pridm' }]);
    shell('surface:a', null);
    shell('surface:k', 'pridm 1');
    expect(await answer(await request({ name: 'pridm', args: ['1'] }))).toMatchObject({ status: 'existing', surfaceId: 'surface:k' });
    expect(typed['surface:k']).toEqual([]);
    expect(await paramsOf('surface:k')).not.toHaveProperty('toolPreview');
    // Pinned, it is the keyed match a preview of its arguments reveals.
    expect(await answer(await request(preview('1', 'k')))).toMatchObject({ status: 'existing', surfaceId: 'surface:k' });
    expect(leafCount()).toBe(2);
  });

  it('saves a keyed slot\'s key in its own field, never as the mark a build without keys reads', async () => {
    installKeyedHost();
    await mountWall([{ id: 'surface:k', params: pridmParams('1', 'k'), title: 'pridm' }]);
    shell('surface:a', null);
    shell('surface:k', 'pridm 1');
    const state = await saved();
    const row = state.panes.find(pane => pane.id === 'surface:k')?.tool;
    expect(row).toMatchObject({ previewSlot: 'k' });
    expect(row).not.toHaveProperty('preview');
    expect(state.lathLayout.leafMeta['surface:k'].params?.toolPreview).toBe('k');
  });
});
