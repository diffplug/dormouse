/**
 * @vitest-environment jsdom
 *
 * The improve modal through a mounted Wall: a Tool's Terminal Context opens it,
 * and it shows and copies only what the host recorded.
 */
import { act } from 'react';
import { type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { parseToolAnnounce } from '@dor-tools/api/osc';
import { Wall } from '../Wall';
import { IS_MAC, setPlatform } from '../../lib/platform';
import { FakePtyAdapter } from '../../lib/platform/fake-adapter';
import * as terminalRegistry from '../../lib/terminal-registry';
import { pendingShellOpts } from '../../lib/terminal-store';
import { cwdFromOsc7 } from '../../lib/terminal-state';
import { recordToolAnnounce, resetToolAnnounces } from '../../lib/tool-announce-store';
import * as lathWallEngine from './lath-wall-engine';
import { terminalLeafMeta } from './lath-wall-engine';
import { toolImproveFacts, toolImprovePrompt } from './tool-improve-prompt';
import { mountWallHarness, type WallHarness } from './wall-test-utils';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../TerminalPane', () => ({
  TerminalPane: ({ id, isFocused }: { id: string; isFocused?: boolean }) => (
    <div data-testid="terminal-pane" data-session-id={id} data-focused={isFocused ? 'true' : 'false'} />
  ),
}));

let harness: WallHarness;
let container: HTMLDivElement;
let root: Root;
let fake: FakePtyAdapter;

const TOOL = 'surface:t';
const PARAMS = {
  surfaceType: 'tool', command: "view '/repo/a b.md'", toolArgv: ['view', '/repo/a b.md'], cwd: '/repo', toolName: 'viewer', toolScope: 'user',
  toolRender: 'iframe', toolPort: 'announced', toolTarget: '/repo/a b.md', toolOrigin: { file: '/config/tools/dormouse.yml' },
  toolLaunch: { cwd: '/repo/docs', args: ['a b.md'] },
};
/** Everything a running Tool or its page can set. */
const LEAKS = ['AnnouncedPath', 'AnnouncedName', 'TitleCandidate', 'ReportedDirectory', 'Retitled', 'Moved', '5173'];

beforeEach(() => {
  fake = new FakePtyAdapter();
  setPlatform(fake);
  harness = mountWallHarness();
  ({ container, root } = harness);
});

afterEach(() => {
  harness.dispose();
  for (const id of ['surface:a', TOOL]) terminalRegistry.removeTerminalPaneState(id);
  resetToolAnnounces();
  vi.restoreAllMocks();
});

/** A Wall of a plain terminal beside the Tool, whose run has announced and reported all it can. */
async function mountTool(mode: 'command' | 'passthrough' = 'passthrough') {
  const engine = vi.spyOn(lathWallEngine, 'createLathWallEngine');
  await act(async () => root.render(<Wall initialMode={mode} restoredLathLayout={{
    version: 1,
    tree: { root: { kind: 'split', dir: 'row', children: [{ node: { kind: 'leaf', id: 'surface:a' }, weight: 0.5 }, { node: { kind: 'leaf', id: TOOL }, weight: 0.5 }] } },
    leafMeta: {
      'surface:a': { component: 'terminal', tabComponent: 'terminal', title: 'shell' },
      [TOOL]: { component: 'tool', tabComponent: 'tool', title: 'viewer', params: PARAMS },
    },
  }} />));
  await harness.flush();
  act(() => {
    recordToolAnnounce(TOOL, parseToolAnnounce('serve;{"v":1,"port":5173,"path":"/AnnouncedPath","name":"AnnouncedName"}')!);
    terminalRegistry.applyTerminalSemanticEvents(TOOL, [
      { type: 'title', title: { title: 'TitleCandidate', source: 'osc2', updatedAt: 1 } },
      { type: 'cwd', cwd: cwdFromOsc7('file:///ReportedDirectory')! },
    ]);
  });
  return engine.mock.results[0].value as lathWallEngine.LathWallEngine;
}

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"][aria-labelledby="tool-improve-title"]');
const shutTexts = () => [...dialog()!.querySelectorAll('[data-collapse="shut"]')].map(element => element.textContent);
const dialogButton = (label: string | RegExp) => [...dialog()!.querySelectorAll('button')]
  .find(button => typeof label === 'string' ? button.getAttribute('aria-label') === label : label.test(button.textContent ?? ''))!;

async function openImprove() {
  await act(async () => container.querySelector(`[data-pane-header-for="${TOOL}"]`)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
  await act(async () => container.querySelector<HTMLButtonElement>('[data-terminal-context] button[aria-label="Improve this Tool"]')!.click());
  await harness.flush();
}

it('opens from the Tool\'s context in its place, and shows and copies nothing the running Tool said', async () => {
  await mountTool();
  const write = vi.fn(async (_text: string) => {});
  Object.assign(fake, { writeClipboardText: write });
  await openImprove();
  const context = container.querySelector('[data-terminal-context]');
  expect(context === null || context.hasAttribute('inert')).toBe(true);
  expect(dialog()).not.toBeNull();
  expect(document.activeElement).toBe(dialogButton(/Copy prompt/));
  // The facts start hidden, rows and prompt lines alike, yet Copy prompt takes the whole prompt.
  const hidden = shutTexts().join('\n');
  for (const fact of ['Launch cwd', 'It was started in `/repo/docs`.']) expect(hidden).toContain(fact);
  expect(hidden).not.toContain('<full details included here>');
  await act(async () => dialogButton(/Copy prompt/).click());
  expect(write).toHaveBeenLastCalledWith(toolImprovePrompt(toolImproveFacts(TOOL, PARAMS)!));
  await act(async () => dialogButton(/Show details/).click());
  // Only the placeholders hide now.
  const shut = shutTexts();
  expect(shut).toHaveLength(1);
  expect(shut[0]).toContain('<full details included here>');
  const shown = dialog()!.textContent!;
  for (const fact of ['viewer', TOOL, '/config/tools/dormouse.yml', '/repo/docs', 'a b.md']) expect(shown).toContain(fact);
  // Retitling itself or reporting another directory changes nothing in it.
  act(() => terminalRegistry.applyTerminalSemanticEvents(TOOL, [
    { type: 'title', title: { title: 'Retitled', source: 'osc2', updatedAt: 2 } },
    { type: 'cwd', cwd: cwdFromOsc7('file:///Moved')! },
  ]));
  expect(dialog()!.textContent).toBe(shown);

  // Cmd/Ctrl+C copies the prompt, unless text in the dialog is selected: that copies itself.
  const copyKey = () => new KeyboardEvent('keydown', { key: 'c', code: 'KeyC', metaKey: IS_MAC, ctrlKey: !IS_MAC, bubbles: true, cancelable: true });
  const promptBlock = dialog()!.querySelector('pre')!;
  document.getSelection()!.selectAllChildren(promptBlock);
  await act(async () => promptBlock.dispatchEvent(copyKey()));
  expect(write).toHaveBeenCalledTimes(1);
  // A selection left behind the dialog is not what the user means to copy.
  const behind = document.body.appendChild(document.createElement('p'));
  behind.textContent = 'left behind';
  document.getSelection()!.selectAllChildren(behind);
  await act(async () => { const button = dialogButton(/Copy prompt/); button.dispatchEvent(copyKey()); button.dispatchEvent(new KeyboardEvent('keyup', { key: 'c', code: 'KeyC', bubbles: true })); });
  document.getSelection()!.removeAllRanges();
  behind.remove();
  const [, [written]] = write.mock.calls;
  expect(written).toBe(toolImprovePrompt(toolImproveFacts(TOOL, PARAMS)!));
  expect(written).toContain('It was started in `/repo/docs`.');
  for (const text of [shown, written]) for (const leaked of LEAKS) expect(text).not.toContain(leaked);

  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(dialog()).toBeNull();
});

it('holds the Wall\'s keys while it is open', async () => {
  await mountTool('command');
  await openImprove();
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
  expect(container.querySelector('[data-terminal-context]')).toBeNull();
  // `a` opens the selected pane's context in command mode.
  await act(async () => dialogButton(/Copy prompt/).dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', bubbles: true, cancelable: true })));
  expect(container.querySelector('[data-terminal-context]')).toBeNull();
  expect(dialog()).not.toBeNull();
  // Its numbers choose the approach, never a Workspace.
  await act(async () => { for (const type of ['keydown', 'keyup']) dialogButton(/Copy prompt/).dispatchEvent(new KeyboardEvent(type, { key: '2', code: 'Digit2', bubbles: true, cancelable: true })); });
  expect(dialog()!.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toBe('[2]Reproduce elsewhere, then modify');
});

it('opens a plain terminal in the declaring file\'s directory beside the Tool on Cmd/Ctrl+Enter, and stays open until closed', async () => {
  const lath = await mountTool();
  await openImprove();
  // Cmd/Ctrl+Enter presses it, though Copy prompt has the focus.
  await act(async () => { for (const type of ['keydown', 'keyup']) dialogButton(/Copy prompt/).dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', metaKey: IS_MAC, ctrlKey: !IS_MAC, bubbles: true, cancelable: true })); });
  await harness.flush();
  // The user still has the prompt to copy; only the close button or Escape dismisses it.
  expect(dialog()).not.toBeNull();
  // The terminal opens behind the dialog, so the button confirms it did.
  expect(dialogButton('Open a terminal in /config/tools').textContent).toContain('Opened');
  expect(dialog()!.contains(document.activeElement)).toBe(true);
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await harness.flush();
  expect(dialog()).toBeNull();
  const leaves = lath.store.leafIds();
  expect(leaves).toHaveLength(3);
  const opened = leaves.find(id => id !== 'surface:a' && id !== TOOL)!;
  expect(leaves.indexOf(opened)).toBe(leaves.indexOf(TOOL) + 1);
  expect(pendingShellOpts.get(opened)).toMatchObject({ cwd: '/config/tools' });
  expect(pendingShellOpts.get(opened)?.command).toBeUndefined();
  expect(container.querySelector(`[data-session-id="${opened}"]`)?.getAttribute('data-focused')).toBe('true');
  pendingShellOpts.delete(opened);
  terminalRegistry.removeTerminalPaneState(opened);
});

it('closes once its Surface is no longer a Tool, and stays closed when the Surface becomes one again', async () => {
  const lath = await mountTool();
  await openImprove();
  const tool = lath.getMeta(TOOL)!;
  await act(async () => lath.store.setMeta(TOOL, terminalLeafMeta()));
  await harness.flush();
  expect(dialog()).toBeNull();
  // As a later `dor tool` takes the pane over.
  await act(async () => lath.store.setMeta(TOOL, tool));
  await harness.flush();
  expect(dialog()).toBeNull();
});

it('opens a built-in\'s terminal in the folder holding the user dormouse.yml, where its prompt clones the source', async () => {
  const lath = await mountTool();
  await act(async () => lath.store.setMeta(TOOL, { ...lath.getMeta(TOOL)!, params: { ...PARAMS, toolName: 'file', toolScope: 'builtin', toolOrigin: undefined } }));
  const control = vi.fn(async () => ({ status: 'user-dir' as const, path: '/home/me/.config/dormouse' }));
  Object.assign(fake, { toolControl: control });
  await openImprove();
  expect(dialogButton(/Open terminal at source/)).toBeUndefined();
  await act(async () => { for (const type of ['keydown', 'keyup']) dialogButton(/Copy prompt/).dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', metaKey: IS_MAC, ctrlKey: !IS_MAC, bubbles: true, cancelable: true })); });
  await harness.flush();
  expect(control).toHaveBeenCalledWith({ op: 'user-dir' });
  expect(dialogButton(/Open terminal at user dormouse.yml/).textContent).toContain('Opened');
  const opened = lath.store.leafIds().find(id => id !== 'surface:a' && id !== TOOL)!;
  expect(pendingShellOpts.get(opened)).toMatchObject({ cwd: '/home/me/.config/dormouse' });
  pendingShellOpts.delete(opened);
  terminalRegistry.removeTerminalPaneState(opened);
});
