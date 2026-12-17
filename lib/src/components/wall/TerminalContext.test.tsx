// @vitest-environment jsdom
import { act } from 'react';
import { paneWebviewsOccluded } from '../../lib/pane-webview-occlusion';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ContextChoices, contextTeeth, teethSlots, TerminalContextView, type ContextChoice, type TerminalContextViewProps } from './TerminalContextView';
import { TERMINAL_CONTEXT_TEETH_PX } from '../design';
import { TerminalPaneHeader } from './TerminalPaneHeader';
import { TerminalPanel } from './TerminalPanel';
import { canOpenDirectory, TerminalContext } from './TerminalContext';
import * as terminalRegistry from '../../lib/terminal-registry';
import * as auxTerminals from '../../lib/aux-terminal';
import { NO_TERMINAL_CONTEXT, TerminalContextContext, WallActionsContext, WorkspaceActiveContext, WorkspaceShownContext } from './wall-context';
import { ensureResizeObserver, PortalAnchoredButton, STUB_CHROME, STUB_SCREEN, stubWallActions } from './wall-test-utils';
import { registerAgentBrowserScreen } from './agent-browser-screen';
import { setMouseReporting, removeMouseSelectionState } from '../../lib/mouse-selection';
import { setPlatform } from '../../lib/platform';
import { FakePtyAdapter } from '../../lib/platform/fake-adapter';
import { recordToolFiles } from '../../lib/tool-files-store';
import { rememberBrowserProvider } from './BrowserProviderSwitch';
import { cfg } from '../../cfg';
import { cwdFromOsc633, cwdFromOsc7, cwdFromOsc9_9 } from '../../lib/terminal-state';

vi.mock('../TerminalPane', () => ({ TerminalPane: () => <textarea aria-label="Fake terminal input" /> }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
let props: TerminalContextViewProps;
let previousAnimate: boolean;
const port = (value: number) => ({ port: value, host: 'localhost', url: `http://localhost:${value}/` });
beforeEach(() => {
  rememberBrowserProvider('agent-browser');
  previousAnimate = cfg.layout.animate;
  setPlatform(new FakePtyAdapter()); ensureResizeObserver();
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  props = { mode: 'properties', onModeChange: vi.fn(), surfaceId: 'surface:3', cwd: '~/repo', scan: { status: 'loaded', entries: [port(5173)] },
    todo: false, explorerLabel: 'Reveal in Finder', canExplore: true, offered: ['agent-browser-screencast', 'agent-browser-popout', 'playwright-screencast', 'playwright-popout', 'iframe'],
    onClose: vi.fn(), onCopyId: vi.fn(), onCopyPath: vi.fn(), onExplore: vi.fn(), onTodo: vi.fn(), onPort: vi.fn(), onReset: vi.fn(async () => {}), onPromote: vi.fn(async () => {}),
    children: <div data-aux-terminal="aux"><textarea aria-label="Aux terminal input" /></div> };
});
// jsdom runs focus fixup on an interval it starts on whichever clock is current;
// one started on the fake clock never runs once real timers return, stranding
// every later requestAnimationFrame in this file. So run a frame before
// restoring real timers, and unmount (which can blur a focused control) after.
afterEach(() => { if (vi.isFakeTimers()) act(() => { vi.advanceTimersByTime(20); }); vi.useRealTimers(); act(() => root.unmount()); container.remove(); removeMouseSelectionState('parent'); cfg.layout.animate = previousAnimate; });
const render = () => act(() => root.render(<TerminalContextView {...props} />));
const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const click = async (label: string) => { await act(async () => button(label).click()); };
// A key goes down and comes back up: a context's keys act on release.
const press = (key: string, init: KeyboardEventInit = {}) => act(async () => {
  const target = document.activeElement ?? container;
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  target.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true, ...init }));
});
const list = (label: string) => container.querySelector(`[role="dialog"][aria-label="${label}"]`);
const rows = (label: string) => [...list(label)!.querySelectorAll('[data-choice]')].map(row => row.textContent);
/** Opens the port row's list and chooses `label` from it. */
const openIn = async (label: string) => { await click('Open in…'); await click(label); };
const IMPROVE = 'Improve this Tool';

it('shows static context and initial details together when layout animation is disabled', () => {
  cfg.layout.animate = false;
  props.initialReset = true;
  render();
  const surface = container.querySelector('[data-terminal-context]')!;
  expect(surface.classList.contains('terminal-context-enter')).toBe(false);
  expect(container.querySelector('[role="dialog"]')?.closest('.terminal-context-content')).not.toBeNull();
});

it('keeps the opening action focused and Escape available while suppressing repeat launches', async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  props.onExplore = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  render();
  const launch = button('Reveal in Finder');
  act(() => launch.focus());
  await click('Reveal in Finder');
  expect(launch.disabled).toBe(false);
  expect(launch.getAttribute('aria-disabled')).toBe('true');
  expect(document.activeElement).toBe(launch);
  await click('Reveal in Finder');
  expect(props.onExplore).toHaveBeenCalledOnce();
  act(() => launch.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(props.onClose).toHaveBeenCalledOnce();
  await act(async () => vi.advanceTimersByTime(800));
  expect(launch.getAttribute('aria-busy')).toBe('true');
  await act(async () => finish());
  expect(launch.hasAttribute('aria-disabled')).toBe(false);
  expect(document.activeElement).toBe(launch);
});

it('keeps a pending port launch focused on its trigger, blocks repeats, and clears feedback on failure', async () => {
  const launch = Promise.withResolvers<void>();
  props.onPort = vi.fn(() => launch.promise);
  render();
  const open = button('Open in…');
  act(() => open.focus());
  await openIn('Open in agent-browser screencast');
  expect(list('Open localhost:5173 in')).toBeNull();
  expect(open.textContent).toContain('opening…');
  expect(open.getAttribute('aria-busy')).toBe('true');
  expect(open.disabled).toBe(false);
  expect(document.activeElement).toBe(open);
  await click('Open in…');
  expect(list('Open localhost:5173 in')).toBeNull();
  expect(props.onPort).toHaveBeenCalledOnce();
  await act(async () => launch.reject(new Error('Launch failed')));
  expect(open.hasAttribute('aria-busy')).toBe(false);
  expect(container.querySelector('[data-context-diagnostic]')?.textContent).toBe('Launch failed');
});

it('lists every launch target of every offered provider, numbered by position, without a select', async () => {
  render(); expect(container.querySelector('h1,h2,h3')).toBeNull();
  for (const label of ['Copy absolute path', 'Reveal in Finder']) expect(button(label)).not.toBeNull();
  expect(container.querySelector('select')).toBeNull();
  expect(button('Open in…').textContent).toBe('open [i]n…');
  await click('Open in…');
  // The system browser, which leaves the app, comes after every renderer.
  expect(rows('Open localhost:5173 in')).toEqual(['[1]iframe embed', '[2]agent-browser screencast', '[3]agent-browser popout', '[4]playwright screencast', '[5]playwright popout', '[6]system browser']);
  // Enter takes the first, which stays in the app.
  expect(document.activeElement).toBe(button('Open in iframe embed'));
});
it.each(['system', 'iframe', 'agent-browser-screencast', 'agent-browser-popout'] as const)('dispatches the chosen port to %s', async mode => {
  props.scan = { status: 'loaded', entries: [port(5173), port(6006), port(9229)] }; render();
  expect(button('Choose a port').textContent).toBe('3 [p]orts');
  await click('Choose a port');
  expect(rows('Choose a port')).toEqual(['[1]localhost:5173current', '[2]localhost:6006', '[3]localhost:9229']);
  await act(async () => list('Choose a port')!.querySelector<HTMLButtonElement>('[data-choice-key="2"]')!.click());
  expect(container.querySelector('[data-context-ports]')!.textContent).toContain('localhost:6006');
  const label = { system: 'Open in system browser', iframe: 'Open in iframe embed', 'agent-browser-screencast': 'Open in agent-browser screencast', 'agent-browser-popout': 'Open in agent-browser popout' }[mode];
  await openIn(label); expect(props.onPort).toHaveBeenCalledWith(port(6006), mode); expect(props.onClose).not.toHaveBeenCalled();
});
it('leads the port actions with the native webview where the host has pane webviews', async () => {
  props.offered = [...props.offered, 'webview']; render();
  await click('Open in…');
  expect([...list('Open localhost:5173 in')!.querySelectorAll('button')].slice(0, 2).map(row => row.getAttribute('aria-label'))).toEqual(['Open in native webview', 'Open in iframe embed']);
  await click('Open in native webview'); expect(props.onPort).toHaveBeenCalledWith(port(5173), 'webview');
});
it.each(['scanning', 'failed', 'empty'] as const)('distinguishes %s ports', state => {
  props.scan = state === 'empty' ? { status: 'loaded', entries: [] } : { status: state }; render();
  expect(container.textContent).toContain(state === 'empty' ? 'No listening ports' : state === 'failed' ? 'Port scan failed' : 'Scanning ports');
  expect(button('Open in…')).toBeNull();
});

it('drops a Tool\'s improve label, then compacts the Surface id, as the header narrows', async () => {
  let width = 560;
  const observers = new Set<() => void>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { observers.add(callback); }
    observe() {} disconnect() {} unobserve() {}
  });
  const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function(this: HTMLElement) { return this.hasAttribute('data-context-title') ? width : 0; });
  // Ten pixels a character, twenty an icon: ref 130, improve 160 or 50 bare, the actions 190; gaps 10.
  const offset = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function(this: HTMLElement) {
    return (this.textContent?.length ?? 0) * 10 + this.querySelectorAll('svg').length * 20;
  });
  const computed = window.getComputedStyle;
  const style = vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) =>
    element.hasAttribute('data-context-title') ? { ...computed(element, pseudo), columnGap: '10px' } as CSSStyleDeclaration : computed(element, pseudo));
  const faces = () => ['Copy surface:3', IMPROVE].map(label => button(label)?.textContent);
  const narrow = (steps: [number, (string | undefined)[]][]) => {
    for (const [next, expected] of steps) {
      act(() => { width = next; observers.forEach(notify => notify()); });
      expect(faces(), `at ${next}`).toEqual(expected);
    }
  };
  try {
    render();
    const id = '[s]urface:3';
    const improve = 'i[m]prove tool';
    expect(faces()).toEqual([id, undefined]);
    narrow([[330, [id, undefined]], [329, ['[s]', undefined]], [400, [id, undefined]]]);
    // Gaining the action re-fits the row with it measured; a bare action keeps its key until the id's label drops.
    props.onImprove = vi.fn();
    render();
    expect(faces()).toEqual([id, '[m]']);
    narrow([
      [500, [id, improve]], [499, [id, '[m]']],
      [390, [id, '[m]']], [389, ['[s]', '']],
      [500, [id, improve]],
    ]);
  } finally { client.mockRestore(); offset.mockRestore(); style.mockRestore(); vi.unstubAllGlobals(); }
});

it('re-fits the title row when its aux terminal placement buttons change', () => {
  // Observers here see only the elements they observe, so an unobserved group cannot trigger a re-fit.
  const observed = new Map<Element, Set<() => void>>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: () => void) {}
    observe(element: Element) { observed.set(element, (observed.get(element) ?? new Set()).add(this.callback)); }
    disconnect() { for (const callbacks of observed.values()) callbacks.delete(this.callback); }
    unobserve() {}
  });
  const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function(this: HTMLElement) { return this.hasAttribute('data-context-title') ? 350 : 0; });
  // As above; each placement side and the close add a twenty-pixel icon to the actions group.
  const offset = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function(this: HTMLElement) {
    return (this.textContent?.length ?? 0) * 10 + this.querySelectorAll('svg').length * 20;
  });
  try {
    props.placement = { side: 'bottom', available: ['bottom'], onChange: vi.fn() };
    render();
    expect(button('Copy surface:3').textContent).toBe('[s]urface:3');
    props.placement = { side: 'bottom', available: ['bottom', 'top'], onChange: vi.fn() };
    render();
    const actions = container.querySelector('[data-context-header-actions]')!;
    act(() => observed.get(actions)?.forEach(notify => notify()));
    expect(button('Copy surface:3').textContent).toBe('[s]');
  } finally { client.mockRestore(); offset.mockRestore(); vi.unstubAllGlobals(); }
});

it('drops the explorer label, and its busy text, before truncating the directory', async () => {
  let width = 400;
  const observers = new Set<() => void>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { observers.add(callback); }
    observe() {} disconnect() {} unobserve() {}
  });
  const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function(this: HTMLElement) { return this.hasAttribute('data-context-dir') ? width : 0; });
  const offset = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100);
  const resize = (next: number) => act(() => { width = next; observers.forEach(notify => notify()); });
  try {
    render();
    expect(button('Reveal in Finder').textContent).toBe('[r]eveal in Finder');
    resize(250);
    expect(button('Reveal in Finder').textContent).toBe('[r]');
    props.onExplore = vi.fn(() => new Promise<void>(() => {}));
    render();
    await click('Reveal in Finder');
    expect(button('Reveal in Finder').getAttribute('aria-busy')).toBe('true');
    expect(button('Reveal in Finder').textContent).toBe('[r]');
    resize(400);
    expect(button('Reveal in Finder').textContent).toContain('[r]eveal in Finder');
  } finally { client.mockRestore(); offset.mockRestore(); vi.unstubAllGlobals(); }
});

it('confirms the unlabeled path copy with the check alone, keeping its width', async () => {
  props.onCopyPath = vi.fn(async () => {});
  render();
  await click('Copy absolute path');
  const copy = button('Copy absolute path');
  expect(copy.querySelector('[role="status"] svg')).not.toBeNull();
  expect(copy.textContent).toBe('[c]');
});

it('shows a list its key opens inside the context, and holds the keys until a choice or Escape', async () => {
  props.scan = { status: 'loaded', entries: [port(5173), port(6006), port(9229)] };
  render();
  act(() => container.querySelector<HTMLElement>('[data-terminal-context]')!.focus());
  await press('p');
  expect(list('Choose a port')!.contains(document.activeElement)).toBe(true);
  await press('t');
  expect(props.onTodo).not.toHaveBeenCalled();
  await press('2');
  expect(list('Choose a port')).toBeNull();
  expect(container.querySelector('[data-context-ports]')!.textContent).toContain('localhost:6006');
  await press('p');
  await press('Escape');
  expect(list('Choose a port')).toBeNull();
  expect(props.onClose).not.toHaveBeenCalled();
  await press('t');
  expect(props.onTodo).toHaveBeenCalledOnce();
});

it('numbers list rows by position, a disabled row too, and keys a row by its own letter where it names one', async () => {
  const chosen = vi.fn();
  const choice = (text: string, more: Partial<ContextChoice> = {}): ContextChoice => ({ text, onChoose: () => chosen(text), ...more });
  props.workspaceMove = <ContextChoices label="Move to workspace" shortcut="w" choices={[
    choice('workspace:2 — refused', { disabled: true, label: 'Refused' }), choice('workspace:3 — notes'), choice('New workspace', { key: 'n' }),
    ...[4, 5, 6, 7, 8, 9, 10].map(n => choice(`workspace:${n}`)),
  ]}>move</ContextChoices>;
  render();
  act(() => container.querySelector<HTMLElement>('[data-terminal-context]')!.focus());
  await press('w');
  expect(rows('Move to workspace')).toEqual(['[1]workspace:2 — refused', '[2]workspace:3 — notes', '[n]New workspace', '[4]workspace:4', '[5]workspace:5', '[6]workspace:6', '[7]workspace:7', '[8]workspace:8', '[9]workspace:9', 'workspace:10']);
  expect(button('Refused').title).toBe('Refused');
  // Focus lands on the first enabled row, so Enter takes it.
  expect(document.activeElement).toBe(button('workspace:3 — notes'));
  await press('1');
  await press('3');
  expect(chosen).not.toHaveBeenCalled();
  await press('n');
  expect(chosen).toHaveBeenCalledExactlyOnceWith('New workspace');
  expect(list('Move to workspace')).toBeNull();
  await press('w');
  await press('9');
  expect(chosen).toHaveBeenLastCalledWith('workspace:9');
});

it('remembers a chosen provider, listing it first on reopening', async () => {
  render();
  await openIn('Open in playwright screencast');
  expect(props.onPort).toHaveBeenCalledWith(port(5173), 'playwright-screencast');
  act(() => root.render(null));
  render();
  await click('Open in…');
  expect(rows('Open localhost:5173 in').slice(1, 5)).toEqual(['[2]playwright screencast', '[3]playwright popout', '[4]agent-browser screencast', '[5]agent-browser popout']);
});
it('disables unsupported host capabilities with an explanation', async () => {
  props.offered = ['playwright-screencast', 'playwright-popout', 'iframe']; props.canExplore = false; render();
  await click('Open in…');
  expect(button('Open in agent-browser popout')).toBeNull();
  expect(button('Open in playwright popout').disabled).toBe(false);
  expect(button('Directory unavailable on this host').disabled).toBe(true);
});
it('keeps aux terminal keystrokes out of context dismissal', () => {
  props.mode = 'aux';
  render(); const input = container.querySelector('textarea')!;
  act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(props.onClose).not.toHaveBeenCalled();
  act(() => button('Close terminal context').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(props.onClose).toHaveBeenCalledOnce();
});
it('keeps presses in an aux terminal\'s portaled copy editor out of context dismissal', () => {
  props.mode = 'aux';
  props.children = <div data-aux-terminal="aux"><PortalAnchoredButton /></div>;
  render();
  const editor = document.querySelector<HTMLButtonElement>('[data-portaled]')!;
  expect(container.contains(editor)).toBe(false);
  act(() => editor.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
  expect(props.onClose).not.toHaveBeenCalled();
  act(() => document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
  expect(props.onClose).toHaveBeenCalledOnce();
});
it('holds the keys in a list whose every row is disabled, Escape closing only the list', async () => {
  props.workspaceMove = <ContextChoices label="Move to workspace" shortcut="w" choices={[{ text: 'New workspace', key: 'n', disabled: true, label: 'Already alone', onChoose: vi.fn() }]}>move</ContextChoices>;
  render();
  act(() => container.querySelector<HTMLElement>('[data-terminal-context]')!.focus());
  await press('w');
  expect(list('Move to workspace')!.contains(document.activeElement)).toBe(true);
  await press('t');
  expect(props.onTodo).not.toHaveBeenCalled();
  await press('Escape');
  expect(list('Move to workspace')).toBeNull();
  expect(props.onClose).not.toHaveBeenCalled();
});

it('presses nothing on a held Enter or Space, in the properties or the list the first press opened', async () => {
  render();
  const held = (key: string) => { const event = new KeyboardEvent('keydown', { key, repeat: true, bubbles: true, cancelable: true }); act(() => { document.activeElement!.dispatchEvent(event); }); return event.defaultPrevented; };
  act(() => button('Open in…').focus());
  expect(held('Enter')).toBe(true);
  expect(held(' ')).toBe(true);
  await click('Open in…');
  expect(document.activeElement).toBe(button('Open in iframe embed'));
  expect(held('Enter')).toBe(true);
  expect(held(' ')).toBe(true);
  // A fresh press is the button's own.
  const fresh = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  act(() => { document.activeElement!.dispatchEvent(fresh); });
  expect(fresh.defaultPrevented).toBe(false);
  expect(props.onPort).not.toHaveBeenCalled();
});

it('presses nothing on a held Enter in the Tool switch list', async () => {
  props = { ...props, terminalRole: 'tool', display: { url: 'http://localhost:5173/', current: 'iframe', offered: ['iframe', 'agent-browser-screencast'], onDisplay: vi.fn() } };
  render();
  const held = () => { const event = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true }); act(() => { document.activeElement!.dispatchEvent(event); }); return event.defaultPrevented; };
  act(() => button('Switch where this page shows').focus());
  expect(held()).toBe(true);
  await click('Switch where this page shows');
  expect(list('Switch where this page shows')?.contains(document.activeElement)).toBe(true);
  expect(held()).toBe(true);
  expect(props.display!.onDisplay).not.toHaveBeenCalled();
});

it('answers no key while its Workspace is hidden', async () => {
  act(() => root.render(<WorkspaceActiveContext.Provider value={false}><TerminalContextView {...props} /></WorkspaceActiveContext.Provider>));
  act(() => container.querySelector<HTMLElement>('[data-terminal-context]')!.focus());
  await press('t');
  await press('Escape');
  expect(props.onTodo).not.toHaveBeenCalled();
  expect(props.onClose).not.toHaveBeenCalled();
});

it('requires explicit confirmation before resetting an aux terminal, numbered, Keep first', async () => {
  props.mode = 'aux';
  render(); await click('Reset aux terminal'); await click('Keep aux terminal'); expect(props.onReset).not.toHaveBeenCalled();
  await click('Reset aux terminal'); await click('Discard and reset'); expect(props.onReset).toHaveBeenCalledOnce();
  // By key: focus starts on Keep, so Enter keeps; each number acts at once.
  await click('Reset aux terminal');
  expect(document.activeElement).toBe(button('Keep aux terminal'));
  expect(rows('Reset aux terminal')).toEqual(['[1]Keep aux terminal', '[2]Discard and reset']);
  // Enter's target is drawn, and the drawing follows focus.
  const active = () => [...list('Reset aux terminal')!.querySelectorAll('[data-active]')].map(row => row.textContent);
  expect(active()).toEqual(['[1]Keep aux terminal']);
  await press('ArrowDown');
  expect(active()).toEqual(['[2]Discard and reset']);
  await press('ArrowUp');
  await press('1');
  expect(list('Reset aux terminal')).toBeNull();
  // Its last row names the way out, and takes it.
  await click('Reset aux terminal');
  const cancel = list('Reset aux terminal')!.querySelector<HTMLButtonElement>('[data-choice-escape]')!;
  expect(cancel.textContent).toBe('[Esc]cancel');
  await act(async () => cancel.click());
  expect(list('Reset aux terminal')).toBeNull();
  await click('Reset aux terminal');
  await press('2');
  expect(props.onReset).toHaveBeenCalledTimes(2);
});

it('resets at once, with no question, when Labs makes the old aux terminal a pending kill', async () => {
  props.mode = 'aux';
  props.resetAsks = false; render();
  await click('Reset aux terminal');
  expect(props.onReset).toHaveBeenCalledOnce();
  expect(container.textContent).not.toContain('Discard and reset');
});

it('keeps a failed promotion visible and retryable', async () => {
  props.mode = 'aux';
  props.onPromote = vi.fn(async () => { throw new Error('Placement failed'); }); render(); await click('Move this terminal into a new pane');
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Placement failed'); expect(props.onClose).not.toHaveBeenCalled();
});
it('keeps a submitting detail button focused so the dialog keeps Escape and its Tab trap', async () => {
  let reject!: (reason: Error) => void;
  props.onReset = vi.fn(() => new Promise<void>((_resolve, fail) => { reject = fail; }));
  props.initialReset = true; render();
  const discard = button('Discard and reset');
  act(() => discard.focus());
  await click('Discard and reset');
  // In flight: inert via aria-disabled only, so the browser cannot blur it.
  expect(discard.disabled).toBe(false);
  expect(discard.getAttribute('aria-disabled')).toBe('true');
  expect(document.activeElement).toBe(discard);
  await click('Discard and reset');
  expect(props.onReset).toHaveBeenCalledOnce();
  await act(async () => reject(new Error('Reset refused')));
  // The failure keeps the dialog open, and focus never left the button.
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Reset refused');
  expect(container.querySelector('[role="dialog"]')).not.toBeNull();
  expect(discard.hasAttribute('aria-disabled')).toBe(false);
  expect(document.activeElement).toBe(discard);
  // So the <section>'s handlers still receive Tab and Escape from a focused descendant.
  act(() => discard.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })));
  // Focus has to *move* and stay in: `contains` alone passes for a no-op Tab. Which element it
  // lands on is not asserted — jsdom returns a selector list grouped by selector rather than in
  // document order, so the trap's wrap target differs here from a real browser.
  expect(document.activeElement).not.toBe(discard);
  expect(container.querySelector('[role="dialog"]')!.contains(document.activeElement)).toBe(true);
  act(() => (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  expect(props.onClose).not.toHaveBeenCalled();
});
it('keeps the focus ring on an in-flight button while withholding only its hover styling', async () => {
  props.onReset = vi.fn(() => new Promise<void>(() => {}));
  props.initialReset = true; render();
  const discard = button('Discard and reset');
  const rest = discard.className;
  await click('Discard and reset');
  // Hover is gated on aria-disabled; focus-visible is not, so the focused button keeps its ring.
  const hovers = rest.split(' ').filter(c => c.includes('hover:'));
  expect(hovers.length).toBeGreaterThan(0);
  for (const hover of hovers) expect(hover).toContain('not-aria-disabled:');
  for (const ring of ['focus-visible:outline', 'focus-visible:outline-focus-ring', 'enabled:focus-visible:text-link']) expect(discard.className.split(' ')).toContain(ring);
  expect(discard.className).toBe(rest);
});
it('shows both directories in the mismatch warning', () => {
  props.mode = 'aux';
  props.mismatch = true; props.auxCwd = '~/other'; render(); expect(container.querySelector('[role="alert"]')?.textContent).toContain('~/other'); expect(container.querySelector('[role="alert"]')?.textContent).toContain('~/repo');
});
it('shares header and uncaptured body entry points; captured mouse has no Shift escape', () => {
  const open = vi.fn(); const value = { ...NO_TERMINAL_CONTEXT, open };
  act(() => root.render(<TerminalContextContext.Provider value={value}><TerminalPaneHeader id="parent" title={undefined} params={undefined} /><TerminalPanel id="parent" title={undefined} params={undefined} /></TerminalContextContext.Provider>));
  const header = container.querySelector('[data-pane-header-for]')!;
  const body = container.querySelector('textarea')!;
  const rightClick = (target: Element, shiftKey = false) => act(() => target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, shiftKey, clientX: 120, clientY: 90 })));
  rightClick(header); rightClick(body);
  expect(open).toHaveBeenCalledTimes(2);
  for (const call of open.mock.calls) expect(call).toEqual(['parent', { origin: { x: 120, y: 90 } }]);
  act(() => setMouseReporting('parent', 'vt200'));
  rightClick(body); rightClick(body, true); expect(open).toHaveBeenCalledTimes(2);
  rightClick(header); expect(open).toHaveBeenCalledTimes(3);
});


it('never offers Explore for a share or device path, however the terminal reported it', async () => {
  const open = vi.spyOn(auxTerminals, 'openAux').mockResolvedValue({ id: 'aux', parentId: 'unc-row' });
  const unavailable = () => container.querySelector('[aria-label="Directory unavailable on this host"]');
  try {
    for (const [cwd, explorable] of [
      [cwdFromOsc7('file:///home/me/repo'), true],
      [cwdFromOsc7('file:////host/share/repo'), false],
      [cwdFromOsc9_9('\\\\host\\share'), false],
      [cwdFromOsc633('/\\host\\share'), false],
      [cwdFromOsc9_9('\\\\?\\C:\\repo'), false],
    ] as const) {
      terminalRegistry.applyTerminalSemanticEvents('unc-row', [{ type: 'cwd', cwd: cwd! }]);
      await act(async () => root.render(<TerminalContext id="unc-row" mode="properties" />));
      expect(unavailable() === null, cwd!.path).toBe(explorable);
    }
  } finally {
    open.mockRestore();
    terminalRegistry.removeTerminalPaneState('unc-row');
  }
});

it('offers Reset and states only an exit in the aux terminal status row', () => {
  props.mode = 'aux';
  render();
  const row = () => container.querySelector('[aria-label="Aux terminal status"]')!;
  expect(button('Reset aux terminal')).not.toBeNull();
  expect(row().querySelector('span.truncate')).toBeNull();
  props.exited = true; render();
  expect(row().querySelector('span.truncate')?.textContent).toBe('Aux exited');
  expect(button('Reset aux terminal')).not.toBeNull();
});

it('shows a running Tool command that spans lines on one', () => {
  props.mode = 'aux';
  props = { ...props, terminalRole: 'tool', runningCommand: 'cd web\npnpm dev' };
  render();
  expect(container.querySelector('[title^="Running "]')?.getAttribute('title')).toBe('Running cd web pnpm dev…');
});

it('uses the Tool primary terminal without creating an aux terminal or offering aux terminal lifecycle actions', async () => {
  const openAux = vi.spyOn(auxTerminals, 'openAux');
  const focusTerminal = vi.fn();
  const terminal = vi.spyOn(terminalRegistry, 'getTerminalInstance').mockReturnValue({ focus: focusTerminal } as unknown as ReturnType<typeof terminalRegistry.getTerminalInstance>);
  const focusSurface = vi.spyOn(terminalRegistry, 'focusSession');
  await act(async () => { root.render(<TerminalContext id="tool-source" mode="aux" title="Storybook" tool />); });
  expect(openAux).not.toHaveBeenCalled();
  expect(container.querySelector('[data-context-terminal="tool-source"]')).not.toBeNull();
  expect(container.querySelector('[data-aux-terminal]')).toBeNull();
  expect(container.querySelector('[aria-label="Tool terminal status"]')).not.toBeNull();
  expect(container.querySelector('[aria-label="Reset aux terminal"]')).toBeNull();
  expect(container.querySelector('[aria-label="Move this terminal into a new pane"]')).toBeNull();
  act(() => container.querySelector('[data-context-terminal]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
  expect(focusTerminal).toHaveBeenCalledOnce();
  expect(focusSurface).not.toHaveBeenCalled();
  openAux.mockRestore(); terminal.mockRestore(); focusSurface.mockRestore();
});

it('offers improve only when given it, closing the context as it opens the modal', async () => {
  render();
  expect(button(IMPROVE)).toBeNull();
  props = { ...props, terminalRole: 'tool', onImprove: vi.fn() };
  render();
  await click(IMPROVE);
  expect(props.onImprove).toHaveBeenCalledOnce();
  expect(props.onClose).toHaveBeenCalledOnce();
  // `m` answers it, as its label shows.
  expect(button(IMPROVE).textContent).toBe('i[m]prove tool');
  await act(async () => { for (const type of ['keydown', 'keyup']) container.querySelector('[data-terminal-context]')!.dispatchEvent(new KeyboardEvent(type, { key: 'm', bubbles: true, cancelable: true })); });
  expect(props.onImprove).toHaveBeenCalledTimes(2);
});

it('offers Keep open only for a preview slot, as a focusable button that keeps focus in the context', async () => {
  props = { ...props, terminalRole: 'tool', runningCommand: 'view a.md' };
  render();
  expect(button('Keep open')).toBeNull();
  props.onKeepPreview = vi.fn();
  render();
  const keep = button('Keep open');
  expect(keep.textContent).toBe('Keep open[k]');
  expect(keep.disabled).toBe(false);
  expect(keep.tabIndex).toBe(0);
  act(() => keep.focus());
  expect(document.activeElement).toBe(keep);
  await click('Keep open');
  expect(props.onKeepPreview).toHaveBeenCalledOnce();
  // The action leaves with the mark; Escape still closes from the context.
  props.onKeepPreview = undefined;
  render();
  expect(button('Keep open')).toBeNull();
  expect(document.activeElement?.hasAttribute('data-terminal-context')).toBe(true);
  act(() => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(props.onClose).toHaveBeenCalledOnce();
});

it('cuts 90° teeth corner to corner in every other slot along the edge facing the source', () => {
  // An odd count of tooth-wide slots, so a tooth stands at each end.
  expect(teethSlots(180)).toBe(9);
  expect(teethSlots(220)).toBe(11);
  expect(teethSlots(5)).toBe(1);
  const { clip, path, viewBox } = contextTeeth('left', 5);
  // In a strip one tooth deep and one unit per slot: tips at the edge in the even slots, the odd ones flat at the depth.
  expect(viewBox).toBe(`0 0 ${TERMINAL_CONTEXT_TEETH_PX} 5`);
  const D = TERMINAL_CONTEXT_TEETH_PX;
  expect(path).toBe(`M${D},0 L0,0.5 L${D},1 L${D},2 L0,2.5 L${D},3 L${D},4 L0,4.5 L${D},5`);
  // The clip keeps the halo past the other three sides, never past the tips.
  expect(clip).toContain('calc(100% + 16px) calc(0% - 16px)');
  expect(clip).toContain('0px 90%');
  expect(clip).not.toMatch(/(^|[(,]\s*)-\d/);
  expect(contextTeeth('bottom', 1).path).toBe(`M0,0 L0.5,${D} L1,0`);
  expect(contextTeeth('bottom', 1).clip).toContain(`50% calc(100% - 0px)`);
});

it('faces its teeth toward the source and carries the terminal ground into them', () => {
  props.mode = 'aux';
  props.placement = { side: 'right', available: ['right'], onChange: vi.fn() };
  render();
  const context = container.querySelector<HTMLElement>('[data-terminal-context]')!;
  expect(context.dataset.contextTeeth).toBe('left');
  const ground = container.querySelector<HTMLElement>('[data-context-ground]')!;
  expect(ground.style.borderLeft).toBe(`${TERMINAL_CONTEXT_TEETH_PX}px solid transparent`);
  expect(ground.style.borderRight).toBe('');
  props.placement = undefined;
  render();
  expect(context.dataset.contextTeeth).toBeUndefined();
  expect(ground.style.borderLeft).toBe('');
});

it('shows properties alone, then the terminal alone, each offering the other', async () => {
  render();
  for (const label of ['Open in…', 'Copy absolute path']) expect(button(label)).not.toBeNull();
  expect(container.querySelector('[role="switch"][aria-label^="TODO"]')).not.toBeNull();
  expect(container.querySelector('textarea')).toBeNull();
  expect(button('Reset aux terminal')).toBeNull();
  await click('Show aux terminal');
  // Into the terminal is into its keyboard.
  expect(props.onModeChange).toHaveBeenCalledWith('aux', true);
  // The switch leaves with its view; focus stays in the context for Escape and Tab.
  expect(document.activeElement?.hasAttribute('data-terminal-context')).toBe(true);
  props.mode = 'aux';
  render();
  expect(container.querySelector('textarea')).not.toBeNull();
  for (const label of ['Reset aux terminal', 'Move this terminal into a new pane', 'Close terminal context']) expect(button(label)).not.toBeNull();
  for (const label of ['Open in…', 'Copy absolute path']) expect(button(label)).toBeNull();
  await click('Show properties');
  expect(props.onModeChange).toHaveBeenLastCalledWith('properties');
});

it('focuses the terminal once per request, once it shows, and the controls otherwise', async () => {
  const aux = { id: 'focus-aux', parentId: 'focus-source' };
  const open = vi.spyOn(auxTerminals, 'openAux').mockResolvedValue(aux);
  const get = vi.spyOn(auxTerminals, 'getAux').mockReturnValue(undefined);
  const focus = vi.spyOn(terminalRegistry, 'focusSession').mockImplementation(() => {});
  const frame = () => act(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  try {
    await act(async () => root.render(<TerminalContext id="focus-source" mode="aux" />));
    get.mockReturnValue(aux);
    await act(async () => root.render(<TerminalContext id="focus-source" mode="aux" />));
    await frame();
    expect(focus).not.toHaveBeenCalled();
    await act(async () => root.render(<></>));
    // Still starting: the focus waits for the aux terminal.
    get.mockReturnValue(undefined);
    await act(async () => root.render(<TerminalContext id="focus-source" mode="aux" focusRequest={1} />));
    await frame();
    expect(focus).not.toHaveBeenCalled();
    get.mockReturnValue(aux);
    await act(async () => root.render(<TerminalContext id="focus-source" mode="aux" focusRequest={1} />));
    await frame();
    expect(focus).toHaveBeenCalledExactlyOnceWith('focus-aux', true);
    // Once per opening: the user may have moved on.
    await act(async () => root.render(<TerminalContext id="focus-source" mode="aux" focusRequest={1} title="renamed" />));
    await frame();
    expect(focus).toHaveBeenCalledOnce();
    // A later request, after a trip through properties, focuses again.
    await act(async () => root.render(<TerminalContext id="focus-source" mode="properties" />));
    await act(async () => root.render(<TerminalContext id="focus-source" mode="aux" focusRequest={2} />));
    await frame();
    expect(focus).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.render(<></>));
    open.mockRestore(); get.mockRestore(); focus.mockRestore();
  }
});

it('labels and answers the properties\' keys whatever opened them, in the label where it holds the key', async () => {
  props.placement = { side: 'top', available: ['top', 'bottom'], onChange: vi.fn() };
  const press = (key: string) => act(async () => { for (const type of ['keydown', 'keyup']) container.querySelector('[data-terminal-context]')!.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true })); });
  render();
  // A key in the label is marked there; any other follows the face.
  for (const [label, text] of [['Copy surface:3', '[s]urface:3'], ['Reveal in Finder', '[r]eveal in Finder'], ['Copy absolute path', '[c]'], ['Open in…', 'open [i]n…'], ['Show aux terminal', '[!]']] as const) {
    expect(button(label).textContent, label).toContain(text);
  }
  // The placement arrows and Escape answer unlabeled.
  for (const label of ['Place context at bottom', 'Close terminal context']) expect(button(label).textContent, label).toBe('');
  const alerts = container.querySelector('[data-context-alerts]')!.textContent;
  expect(alerts).toContain('[T]ODO');
  await press('t');
  expect(props.onTodo).toHaveBeenCalledOnce();
  // There is no title explanation.
  await press('d');
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  await press('ArrowDown');
  expect(props.placement.onChange).toHaveBeenCalledWith('bottom');
  // A number alone does nothing; `i` lists the targets, and a number there launches at once.
  await press('1');
  expect(props.onPort).not.toHaveBeenCalled();
  await press('i');
  await act(async () => { const row = document.activeElement!; for (const type of ['keydown', 'keyup']) row.dispatchEvent(new KeyboardEvent(type, { key: '1', bubbles: true, cancelable: true })); });
  expect(props.onPort).toHaveBeenCalledWith(port(5173), 'iframe');
  await press('i');
  expect(list('Open localhost:5173 in')).not.toBeNull();
  // A disclosure keeps the keys from the controls under it.
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true, cancelable: true })); });
  expect(props.onTodo).toHaveBeenCalledOnce();
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  await press('!');
  expect(props.onModeChange).toHaveBeenCalledWith('aux', true);
  // The terminal view is a terminal: it has no keys of its own.
  props.mode = 'aux';
  render();
  expect(container.textContent).not.toContain('[');
});

it('gives a serving Tool no port row, and `i` for its declared renders and Break', async () => {
  const onDisplay = vi.fn();
  const onBreak = vi.fn();
  props = { ...props, terminalRole: 'tool', display: { url: 'http://localhost:5173/', current: 'iframe', offered: ['iframe', 'agent-browser-screencast'], onDisplay, onBreak } };
  render();
  expect(container.querySelector('[data-context-ports]')).toBeNull();
  expect(container.querySelector('[data-context-display]')!.textContent).toBe('iframe embedsw[i]tch…');
  await press('i');
  expect(rows('Switch where this page shows')).toEqual(['[1]iframe embedcurrent', '[2]agent-browser screencast', '[b]break tool apart']);
  await press('2');
  expect(onDisplay).toHaveBeenCalledExactlyOnceWith('agent-browser-screencast');
  expect(props.onClose).toHaveBeenCalledOnce();
  await press('b');
  expect(onBreak).not.toHaveBeenCalled();
  await press('i');
  await press('b');
  expect(onBreak).toHaveBeenCalledOnce();
  expect(props.onClose).toHaveBeenCalledTimes(2);
  // An iframe has no size row; a screencast has the browser context's.
  expect(container.querySelector('[data-context-size]')).toBeNull();
  const onCustom = vi.fn();
  props.display = { ...props.display!, current: 'agent-browser-screencast', size: { resize: true, presets: { desktop: { width: 1440, height: 900 } }, onResize: vi.fn(), onPreset: vi.fn(), onCustom } };
  render();
  expect([...container.querySelector('[data-context-size]')!.querySelectorAll('button')].map(b => b.textContent)).toEqual(['[d]esktop', 'resi[z]e with pane', 'more…[v]']);
  await press('v');
  await press('1');
  expect(onCustom).toHaveBeenCalledOnce();
  // A Tool not serving has neither row.
  props.display = undefined;
  render();
  expect(container.querySelector('[data-context-display], [data-context-ports]')).toBeNull();
});

it('lists what a Tool has open, each row\'s digit opening its numbered actions', async () => {
  const onFile = vi.fn();
  props = { ...props, terminalRole: 'tool', onFile, files: [
    { label: 'before', path: '/Users/me/a/x.ts', display: '~/a/x.ts', canReveal: true, shownHere: true },
    { label: 'after', path: '/Users/me/b/', display: '~/b/', canReveal: false },
  ] };
  render();
  expect([...container.querySelectorAll('[data-context-file]')].map(row => row.textContent)).toEqual(['before~/a/x.ts[1]', 'after~/b/[2]']);
  await press('1');
  // No other pane for what this one already shows.
  expect(rows('before: ~/a/x.ts')).toEqual(['[1]copy path', '[2]reveal in Finder', '[3]open a terminal there']);
  await press('1');
  expect(onFile).toHaveBeenLastCalledWith(props.files![0], 'copy');
  await press('2');
  expect(rows('after: ~/b/')).toEqual(['[1]copy path', '[2]reveal in Finder', '[3]open in another pane', '[4]open a terminal there']);
  onFile.mockClear();
  await press('2');
  expect(onFile).not.toHaveBeenCalled();
  await press('3');
  expect(onFile).toHaveBeenLastCalledWith(props.files![1], 'open');
  onFile.mockRejectedValueOnce(new Error('no such file'));
  await click('Copy path of after: ~/b/');
  expect(container.querySelector('[role="alert"]')!.textContent).toBe('no such file');
  props.files = [];
  render();
  expect(container.querySelector('[data-context-files]')).toBeNull();
});

it('acts on a Tool\'s files as its own untrusted opens, and lists none for a terminal', async () => {
  const platform = new FakePtyAdapter();
  const terminalContext = vi.spyOn(platform, 'terminalContext').mockResolvedValue({ home: '/Users/me' });
  setPlatform(platform);
  const requests: { method: string; surfaceId?: string; params: Record<string, unknown>; oscOpen?: true; oscTrusted?: true; respond(result: unknown): void }[] = [];
  const onRequest = (event: Event) => { const { detail } = event as CustomEvent; requests.push(detail); detail.respond({ ok: true, result: {} }); };
  window.addEventListener('dormouse:control-request', onRequest);
  const context = { ...NO_TERMINAL_CONTEXT, close: vi.fn() };
  const onSplitH = vi.fn();
  const show = (tool: boolean) => act(async () => root.render(<WallActionsContext.Provider value={stubWallActions({ onSplitH })}><TerminalContextContext.Provider value={context}><TerminalContext id="tool" mode="properties" tool={tool} /></TerminalContextContext.Provider></WallActionsContext.Provider>));
  recordToolFiles('tool', [{ path: '/Users/me/a.md' }, { path: '/repo/' }, { path: '/repo/\u202Egnp.sh' }]);
  try {
    await show(false);
    expect(container.querySelector('[data-context-files]')).toBeNull();
    await show(true);
    const rowText = [...container.querySelectorAll('[data-context-file]')].map(row => row.textContent);
    expect(rowText.slice(0, 2)).toEqual(['~/a.md[1]', '/repo/[2]']);
    expect(rowText[2]).not.toContain('\u202E');
    await click('Open folder: ~/a.md'); await click('Open folder: /repo/');
    expect(terminalContext.mock.calls.map(([request]) => request).filter(({ op }) => op !== 'home')).toEqual([
      { op: 'revealFile', id: 'tool', path: '/Users/me/a.md' }, { op: 'openDirectory', id: 'tool', path: '/repo/' },
    ]);
    expect(context.close).not.toHaveBeenCalled();
    await press('1'); await press('3');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: 'surface.tool', surfaceId: 'tool', oscOpen: true, params: { file: '/Users/me/a.md', cwd: '/Users/me' } });
    expect(requests[0].oscTrusted).toBeUndefined();
    await press('2'); await press('4');
    expect(onSplitH).toHaveBeenCalledExactlyOnceWith('tool', 'mouse', '/repo/');
    expect(context.close).toHaveBeenCalledTimes(2);
  } finally { window.removeEventListener('dormouse:control-request', onRequest); recordToolFiles('tool', []); }
});

const SERVING_TOOL = { surfaceType: 'tool', url: 'http://localhost:5173/' };

it('swaps a serving Tool\'s browser from its context, and offers no swap to a terminal or a Tool not serving', async () => {
  const setRenderMode = vi.fn();
  const screen = (id: string) => registerAgentBrowserScreen(id, { snapshot: STUB_SCREEN, chrome: STUB_CHROME, hostCapable: true, renderModes: ['agent-browser-screencast', 'iframe'],
    actions: { engageSync: vi.fn(), openModal: vi.fn(), setRenderMode }, chromeActions: { navigate: vi.fn(), back: vi.fn(), forward: vi.fn(), reload: vi.fn() } });
  const display = () => container.querySelector('[data-context-display]');
  // A Tool's panel registers its screen before it has a page to show.
  const registrations = [screen('idle-tool'), screen('serving-tool'), screen('plain-terminal')];
  try {
    await act(async () => root.render(<TerminalContext id="idle-tool" mode="properties" tool params={{ surfaceType: 'tool' }} />));
    expect(display()).toBeNull();
    await act(async () => root.render(<TerminalContext id="plain-terminal" mode="properties" />));
    expect(display()).toBeNull();
    await act(async () => root.render(<TerminalContext id="serving-tool" mode="properties" tool params={SERVING_TOOL} />));
    await click('Switch where this page shows');
    await click('Open in iframe embed');
    expect(setRenderMode).toHaveBeenCalledExactlyOnceWith('iframe');
  } finally { await act(async () => root.render(<></>)); registrations.forEach(registration => registration.dispose()); }
});

it('gives a serving Tool in a screencast the browser context\'s size row, whose `custom…` opens the Display modal', async () => {
  const openModal = vi.fn();
  const registration = registerAgentBrowserScreen('narrow-tool', { snapshot: STUB_SCREEN, chrome: STUB_CHROME, hostCapable: true, renderModes: ['agent-browser-screencast', 'iframe'],
    actions: { engageSync: vi.fn(), openModal, setRenderMode: vi.fn() }, chromeActions: { navigate: vi.fn(), back: vi.fn(), forward: vi.fn(), reload: vi.fn() } });
  const close = vi.fn();
  try {
    await act(async () => root.render(<TerminalContextContext.Provider value={{ ...NO_TERMINAL_CONTEXT, close }}><TerminalContext id="narrow-tool" mode="properties" tool params={SERVING_TOOL} /></TerminalContextContext.Provider>));
    expect(container.querySelector('[data-context-size]')).not.toBeNull();
    await press('v');
    await click('custom…');
    expect(close).toHaveBeenCalledOnce();
    expect(openModal).toHaveBeenCalledOnce();
  } finally { await act(async () => root.render(<></>)); registration.dispose(); }
});

it('reveals from the opening pointer, or with none from the middle of the edge facing its source', () => {
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 50, width: 400, height: 200 } as DOMRect);
  const origin = () => {
    const style = container.querySelector<HTMLElement>('[data-terminal-context]')!.style;
    return [style.getPropertyValue('--context-origin-x'), style.getPropertyValue('--context-origin-y')];
  };
  try {
    props.placement = { side: 'right', available: ['right', 'top'], onChange: vi.fn() };
    render();
    expect(origin()).toEqual(['0px', '100px']);
    props.placement = { ...props.placement, side: 'top' };
    render();
    expect(origin()).toEqual(['200px', '200px']);
    props.origin = { x: 130, y: 60 };
    render();
    expect(origin()).toEqual(['30px', '10px']);
  } finally { rect.mockRestore(); }
});

it('answers a symbol key printed under Option or AltGr, and no other modified key', () => {
  const press = (key: string, mods: Partial<Pick<KeyboardEventInit, 'altKey' | 'ctrlKey' | 'metaKey'>>) => act(() => { for (const type of ['keydown', 'keyup']) container.querySelector('[data-terminal-context]')!.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...mods })); });
  render();
  press('t', { altKey: true });
  press('t', { ctrlKey: true, altKey: true });
  press('!', { ctrlKey: true });
  press('!', { metaKey: true, altKey: true });
  expect(props.onTodo).not.toHaveBeenCalled();
  expect(props.onModeChange).not.toHaveBeenCalled();
  // AltGr reports Ctrl+Alt on Windows; Option alone on a Mac.
  press('!', { ctrlKey: true, altKey: true });
  expect(props.onModeChange).toHaveBeenCalledTimes(1);
  press('!', { altKey: true });
  expect(props.onModeChange).toHaveBeenCalledTimes(2);
});

it('starts the aux terminal on its first showing, never for properties alone', async () => {
  const open = vi.spyOn(auxTerminals, 'openAux').mockResolvedValue({ id: 'aux', parentId: 'lazy-source' });
  const visible = vi.spyOn(auxTerminals, 'setAuxVisible');
  try {
    await act(async () => root.render(<TerminalContext id="lazy-source" mode="properties" />));
    expect(open).not.toHaveBeenCalled();
    expect(visible).not.toHaveBeenCalled();
    await act(async () => root.render(<TerminalContext id="lazy-source" mode="aux" />));
    expect(open).toHaveBeenCalledWith('lazy-source');
    expect(visible.mock.calls.at(-1)).toEqual(['lazy-source', true]);
    // Back to properties: the aux terminal stays, but stops polling.
    await act(async () => root.render(<TerminalContext id="lazy-source" mode="properties" />));
    expect(visible.mock.calls.at(-1)).toEqual(['lazy-source', false]);
  } finally {
    await act(async () => root.render(<></>));
    open.mockRestore();
    visible.mockRestore();
  }
});

it('position buttons preserve input focus and report the destination', async () => {
  props.mode = 'aux';
  props.placement = { side: 'top', available: ['top', 'bottom'], onChange: vi.fn() };
  render();
  const input = container.querySelector('textarea')!;
  act(() => input.focus());
  const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
  act(() => button('Place context at bottom').dispatchEvent(down));
  expect(down.defaultPrevented).toBe(true);
  await click('Place context at bottom');
  expect(props.placement.onChange).toHaveBeenCalledWith('bottom');
  expect(button('Use automatic aux terminal placement')).toBeNull();
  expect(button('Place context at top').getAttribute('aria-pressed')).toBe('true');
  expect(document.activeElement).toBe(input);
});

it('pauses its aux terminal while its Workspace is out of view, and resumes when it returns', async () => {
  const open = vi.spyOn(auxTerminals, 'openAux').mockResolvedValue({ id: 'aux', parentId: 'hidden-source' });
  const visible = vi.spyOn(auxTerminals, 'setAuxVisible');
  const show = (shown: boolean) => act(async () => root.render(<WorkspaceShownContext.Provider value={shown}><TerminalContext id="hidden-source" mode="aux" /></WorkspaceShownContext.Provider>));
  try {
    await show(true);
    expect(visible.mock.calls.at(-1)).toEqual(['hidden-source', true]);
    await show(false);
    expect(visible.mock.calls.at(-1)).toEqual(['hidden-source', false]);
    await show(true);
    expect(visible.mock.calls.at(-1)).toEqual(['hidden-source', true]);
  } finally {
    await act(async () => root.render(<></>));
    open.mockRestore();
    visible.mockRestore();
  }
});


it('hides every pane webview while it shows, but not from a Workspace out of view', async () => {
  const open = vi.spyOn(auxTerminals, 'openAux').mockResolvedValue({ id: 'aux', parentId: 'hidden-source' });
  const show = (shown: boolean) => act(async () => root.render(<WorkspaceShownContext.Provider value={shown}><TerminalContext id="hidden-source" mode="aux" /></WorkspaceShownContext.Provider>));
  try {
    await show(true);
    expect(paneWebviewsOccluded()).toBe(true);
    await show(false);
    expect(paneWebviewsOccluded()).toBe(false);
  } finally {
    await act(async () => root.render(<></>));
    open.mockRestore();
  }
});

it('offers a Windows file manager a POSIX directory only where it names a drive', () => {
  const at = (path: string, pathKind: 'posix' | 'windows' = 'posix') => ({ path, pathKind, isRemote: false, source: 'osc7' as const, updatedAt: 0 });
  expect(canOpenDirectory(at('/home/me/app'), true)).toBe(false);
  expect(canOpenDirectory(at('/mnt/c/Users/me'), true)).toBe(true);
  expect(canOpenDirectory(at('/mnt/d'), true)).toBe(true);
  expect(canOpenDirectory(at('/c/Users/me'), true)).toBe(true);
  expect(canOpenDirectory(at('C:\\Users\\me', 'windows'), true)).toBe(true);
  expect(canOpenDirectory(at('/home/me/app'), false)).toBe(true);
  expect(canOpenDirectory({ ...at('/home/me/app'), isRemote: true }, false)).toBe(false);
});
