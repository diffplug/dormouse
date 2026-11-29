// @vitest-environment jsdom
import { act } from 'react';
import { paneWebviewsOccluded } from '../../lib/pane-webview-occlusion';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextTeeth, teethSlots, TerminalContextView, type TerminalContextViewProps } from './TerminalContextView';
import { TERMINAL_CONTEXT_TEETH_PX } from '../design';
import { TerminalPaneHeader } from './TerminalPaneHeader';
import { TerminalPanel } from './TerminalPanel';
import { canOpenDirectory, TerminalContext } from './TerminalContext';
import * as terminalRegistry from '../../lib/terminal-registry';
import * as auxTerminals from '../../lib/aux-terminal';
import { TerminalContextContext, WorkspaceActiveContext } from './wall-context';
import { ensureResizeObserver, PortalAnchoredButton } from './wall-test-utils';
import { setMouseReporting, removeMouseSelectionState } from '../../lib/mouse-selection';
import { getPlatform, setPlatform } from '../../lib/platform';
import { FakePtyAdapter } from '../../lib/platform/fake-adapter';
import { rememberBrowserProvider } from './BrowserProviderSwitch';
import { cfg } from '../../cfg';
import { cwdFromOsc633, cwdFromOsc7, cwdFromOsc9_9 } from '../../lib/terminal-state';
import { parseToolAnnounce } from 'dor-tools-lib/osc';
import { clearToolAnnounce, getToolAnnounce, recordToolAnnounce } from '../../lib/tool-announce-store';
import { toolImproveFacts, toolImprovePrompt } from './tool-improve-prompt';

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
  props = { mode: 'properties', onModeChange: vi.fn(), surfaceId: 'surface:3', cwd: '~/repo', titleSources: [{ source: 'OSC 2', value: 'pnpm dev', note: 'Used' }], scan: { status: 'loaded', entries: [port(5173)] },
    watchRule: 'pnpm', watching: false, todo: false, explorerLabel: 'Reveal in Finder', canExplore: true, browserProviders: ['agent-browser', 'playwright'], canIframe: true,
    onClose: vi.fn(), onCopyId: vi.fn(), onCopyPath: vi.fn(), onExplore: vi.fn(), onWatch: vi.fn(), onTodo: vi.fn(), onPort: vi.fn(), onReset: vi.fn(async () => {}), onPromote: vi.fn(async () => {}),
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

it('shows static context and initial details together when layout animation is disabled', () => {
  cfg.layout.animate = false;
  props.initialDetail = 'title';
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

it('keeps a pending port action focused, blocks repeats, and clears feedback on failure', async () => {
  const launch = Promise.withResolvers<void>();
  props.onPort = vi.fn(() => launch.promise);
  render();
  const open = button('Open in agent-browser screencast');
  act(() => open.focus());
  await click('Open in agent-browser screencast');
  expect(open.textContent).toContain('opening…');
  expect(open.getAttribute('aria-busy')).toBe('true');
  expect(open.disabled).toBe(false);
  expect(document.activeElement).toBe(open);
  await click('Open in agent-browser screencast');
  expect(props.onPort).toHaveBeenCalledOnce();
  await act(async () => launch.reject(new Error('Launch failed')));
  expect(open.hasAttribute('aria-busy')).toBe(false);
  expect(container.querySelector('[data-context-diagnostic]')?.textContent).toBe('Launch failed');
});

it('uses labeled title, directory and port actions without a redundant heading', () => {
  render(); expect(container.querySelector('h1,h2,h3')).toBeNull();
  for (const label of ['Explain this title', 'Copy absolute path', 'Reveal in Finder', 'Open in system browser', 'Open in iframe embed', 'Open in agent-browser screencast', 'Open in agent-browser popout']) expect(button(label)).not.toBeNull();
  expect(container.querySelector('select')).toBeNull();
});
it.each(['system', 'iframe', 'agent-browser-screencast', 'agent-browser-popout'] as const)('dispatches the selected port to %s', async mode => {
  props.scan = { status: 'loaded', entries: [port(5173), port(6006), port(9229)] }; render();
  const select = container.querySelector('select')!;
  act(() => { select.value = '6006'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(select.parentElement?.textContent).toContain('3 ports');
  const label = { system: 'Open in system browser', iframe: 'Open in iframe embed', 'agent-browser-screencast': 'Open in agent-browser screencast', 'agent-browser-popout': 'Open in agent-browser popout' }[mode];
  await click(label); expect(props.onPort).toHaveBeenCalledWith(port(6006), mode); expect(props.onClose).not.toHaveBeenCalled();
});
it.each(['scanning', 'failed', 'empty'] as const)('distinguishes %s ports', state => {
  props.scan = state === 'empty' ? { status: 'loaded', entries: [] } : { status: state }; render();
  expect(container.textContent).toContain(state === 'empty' ? 'No listening ports' : state === 'failed' ? 'Port scan failed' : 'Scanning ports');
  expect(button('Open in system browser')).toBeNull();
});
it('moves trailing actions into the dropdown on resize and dispatches hidden actions', async () => {
  let width = 250;
  const observers = new Set<() => void>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { observers.add(callback); }
    observe() {} disconnect() {} unobserve() {}
  });
  const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function(this: HTMLElement) { return this.hasAttribute('data-port-actions') ? width : 0; });
  const offset = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100);
  try {
    render();
    const dropdown = () => container.querySelector<HTMLSelectElement>('[aria-label="More browser actions"]');
    expect(button('Open in system browser')).not.toBeNull();
    expect(button('Open in agent-browser screencast')).toBeNull();
    expect([...dropdown()!.options].map(option => option.value)).toContain('agent-browser-screencast');
    const launch = Promise.withResolvers<void>();
    props.onPort = vi.fn(() => launch.promise); render();
    await act(async () => { dropdown()!.value = 'agent-browser-screencast'; dropdown()!.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(props.onPort).toHaveBeenCalledWith(port(5173), 'agent-browser-screencast');
    expect(dropdown()!.getAttribute('aria-busy')).toBe('true');
    await act(async () => launch.reject(new Error('Launch failed')));
    expect(container.querySelector('[data-context-diagnostic]')?.textContent).toBe('Launch failed');
    act(() => { width = 80; observers.forEach(notify => notify()); });
    expect(button('Open in system browser')).toBeNull();
    expect(dropdown()!.options).toHaveLength(6);
    act(() => { width = 600; observers.forEach(notify => notify()); });
    expect(dropdown()).toBeNull();
    expect(button('Open in agent-browser popout')).not.toBeNull();
  } finally { client.mockRestore(); offset.mockRestore(); vi.unstubAllGlobals(); }
});

it('drops the title explanation label, then compacts the Surface id, as the header narrows', () => {
  let width = 460;
  const observers = new Set<() => void>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { observers.add(callback); }
    observe() {} disconnect() {} unobserve() {}
  });
  const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function(this: HTMLElement) { return this.hasAttribute('data-context-title') ? width : 0; });
  // Ten pixels a character, twenty an icon: ref 110, explanation 130 or 20 bare, aux switch 140, close 20.
  const offset = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function(this: HTMLElement) {
    return (this.textContent?.length ?? 0) * 10 + this.querySelectorAll('svg').length * 20;
  });
  const resize = (next: number) => act(() => { width = next; observers.forEach(notify => notify()); });
  try {
    render();
    expect(button('Explain this title').textContent).toBe('debug title');
    expect(button('Copy surface:3').textContent).toBe('surface:3');
    resize(340);
    expect(button('Explain this title').textContent).toBe('');
    expect(button('Copy surface:3').textContent).toBe('surface:3');
    resize(280);
    expect(button('Copy surface:3').textContent).toBe('');
    resize(460);
    expect(button('Explain this title').textContent).toBe('debug title');
    expect(button('Copy surface:3').textContent).toBe('surface:3');
  } finally { client.mockRestore(); offset.mockRestore(); vi.unstubAllGlobals(); }
});

it('drops the title explanation label, then the improve label, then compacts the Surface id, as a Tool header narrows', async () => {
  let width = 340;
  const observers = new Set<() => void>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { observers.add(callback); }
    observe() {} disconnect() {} unobserve() {}
  });
  const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function(this: HTMLElement) { return this.hasAttribute('data-context-title') ? width : 0; });
  // As above: ref 110, explanation 130 or 20 bare, improve 90 or 20 bare, aux switch 140, close 20.
  const offset = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function(this: HTMLElement) {
    return (this.textContent?.length ?? 0) * 10 + this.querySelectorAll('svg').length * 20;
  });
  const resize = (next: number) => act(() => { width = next; observers.forEach(notify => notify()); });
  const faces = () => ['Copy surface:3', 'Explain this title', IMPROVE].map(label => button(label).textContent);
  try {
    render();
    expect(['Copy surface:3', 'Explain this title'].map(label => button(label).textContent)).toEqual(['surface:3', '']);
    // Gaining the action re-fits the row with it measured.
    props.onCopyImprovePrompt = vi.fn(async () => {});
    render();
    expect(faces()).toEqual(['surface:3', '', '']);
    resize(490);
    expect(faces()).toEqual(['surface:3', 'debug title', 'improve']);
    resize(489);
    expect(faces()).toEqual(['surface:3', '', 'improve']);
    resize(380);
    expect(faces()).toEqual(['surface:3', '', 'improve']);
    resize(379);
    expect(faces()).toEqual(['surface:3', '', '']);
    resize(310);
    expect(faces()).toEqual(['surface:3', '', '']);
    resize(309);
    expect(faces()).toEqual(['', '', '']);
    resize(490);
    expect(faces()).toEqual(['surface:3', 'debug title', 'improve']);
    // Bare, it confirms with the check alone, keeping its width.
    resize(379);
    await click(IMPROVE);
    expect(button(IMPROVE).querySelector('[role="status"] svg')).not.toBeNull();
    expect(button(IMPROVE).textContent).toBe('');
  } finally { client.mockRestore(); offset.mockRestore(); vi.unstubAllGlobals(); }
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
  const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function(this: HTMLElement) { return this.hasAttribute('data-context-title') ? 310 : 0; });
  // As above; each placement side and the close add a twenty-pixel icon to the actions group.
  const offset = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function(this: HTMLElement) {
    return (this.textContent?.length ?? 0) * 10 + this.querySelectorAll('svg').length * 20;
  });
  try {
    props.placement = { side: 'bottom', available: ['bottom'], onChange: vi.fn() };
    render();
    expect(button('Copy surface:3').textContent).toBe('surface:3');
    props.placement = { side: 'bottom', available: ['bottom', 'top'], onChange: vi.fn() };
    render();
    const actions = container.querySelector('[data-context-header-actions]')!;
    act(() => observed.get(actions)?.forEach(notify => notify()));
    expect(button('Copy surface:3').textContent).toBe('');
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
    expect(button('Reveal in Finder').textContent).toContain('reveal in Finder');
    resize(250);
    expect(button('Reveal in Finder').textContent).not.toContain('reveal in Finder');
    props.onExplore = vi.fn(() => new Promise<void>(() => {}));
    render();
    await click('Reveal in Finder');
    expect(button('Reveal in Finder').getAttribute('aria-busy')).toBe('true');
    expect(button('Reveal in Finder').textContent).toBe('');
    resize(400);
    expect(button('Reveal in Finder').textContent).toContain('reveal in Finder');
  } finally { client.mockRestore(); offset.mockRestore(); vi.unstubAllGlobals(); }
});

it('confirms the unlabeled path copy with the check alone, keeping its width', async () => {
  props.onCopyPath = vi.fn(async () => {});
  render();
  await click('Copy absolute path');
  const copy = button('Copy absolute path');
  expect(copy.querySelector('[role="status"] svg')).not.toBeNull();
  expect(copy.textContent).toBe('');
});

it('opens the overflow list from the keyboard rather than letting keys pick its first entry', () => {
  const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function(this: HTMLElement) { return this.hasAttribute('data-port-actions') ? 80 : 0; });
  const offset = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100);
  try {
    render();
    const more = container.querySelector<HTMLSelectElement>('[aria-label="More browser actions"]')!;
    const showPicker = vi.fn();
    more.showPicker = showPicker;
    const cancels = (key: string) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      act(() => { more.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    expect(cancels('ArrowDown')).toBe(true);
    expect(showPicker).toHaveBeenCalledTimes(1);
    expect(cancels('s')).toBe(true);
    expect(cancels('End')).toBe(true);
    expect(showPicker).toHaveBeenCalledTimes(1);
    expect(cancels(' ')).toBe(false);
    expect(cancels('Tab')).toBe(false);
  } finally { client.mockRestore(); offset.mockRestore(); }
});

it('uses one pair of automated actions and remembers the selected provider on reopening', async () => {
  render();
  expect(button('Open in playwright screencast')).toBeNull();
  act(() => button('switch to playwright').click());
  expect(button('Open in agent-browser screencast')).toBeNull();
  await click('Open in playwright screencast');
  expect(props.onPort).toHaveBeenCalledWith(port(5173), 'playwright-screencast');
  act(() => root.render(null));
  render();
  expect(button('Open in playwright popout')).not.toBeNull();
});
it('disables unsupported host capabilities with an explanation', () => {
  props.browserProviders = ['playwright']; props.canExplore = false; render();
  expect(button('Open in agent-browser popout')).toBeNull();
  expect(button('switch to agent-browser')).toBeNull();
  expect(button('Open in playwright popout').disabled).toBe(false);
  expect(button('Directory unavailable on this host').disabled).toBe(true);
});
it('opens title explanation as a disclosure', async () => {
  render(); expect(container.textContent).not.toContain('OSC 2'); await click('Explain this title');
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain('OSC 2');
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
it('requires explicit confirmation before resetting an aux terminal', async () => {
  props.mode = 'aux';
  render(); await click('Reset aux terminal'); await click('Keep aux terminal'); expect(props.onReset).not.toHaveBeenCalled();
  await click('Reset aux terminal'); await click('Discard and reset'); expect(props.onReset).toHaveBeenCalledOnce();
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
  props.initialDetail = 'reset'; render();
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
  props.initialDetail = 'reset'; render();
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
  const open = vi.fn(); const value = { id: null, mounted: null, mode: 'properties' as const, setMode: vi.fn(), terminalFocused: vi.fn(), open, close: vi.fn(), promote: vi.fn(), openPort: vi.fn() };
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


it('offers the rule covering the running script, else that script\'s own key', async () => {
  const clearRules = () => act(() => { for (const name of terminalRegistry.getWatchedCommandsSnapshot()) terminalRegistry.setCommandWatched(name, false); });
  clearRules();
  const open = vi.spyOn(auxTerminals, 'openAux').mockResolvedValue({ id: 'aux', parentId: 'watch-row' });
  terminalRegistry.applyTerminalSemanticEvents('watch-row', [
    { type: 'commandLine', commandLine: 'cd web && pnpm run dev' },
    { type: 'commandStart', source: 'osc633_boundaries' },
  ]);
  const watchSwitch = () => container.querySelector<HTMLButtonElement>('[role="switch"][aria-label^="Watch all"]');
  try {
    act(() => terminalRegistry.setCommandWatched('pnpm', true));
    await act(async () => root.render(<TerminalContext id="watch-row" mode="properties" />));
    // A bare runner rule already covers `pnpm dev`, so the row names — and turns off — that rule.
    expect(watchSwitch()?.getAttribute('aria-label')).toBe('Watch all pnpm commands on');
    await act(async () => watchSwitch()!.click());
    expect(terminalRegistry.getWatchedCommandsSnapshot()).toEqual([]);
    expect(watchSwitch()?.getAttribute('aria-label')).toBe('Watch all pnpm dev commands off');
    await act(async () => watchSwitch()!.click());
    expect(terminalRegistry.getWatchedCommandsSnapshot()).toEqual(['pnpm dev']);
  } finally {
    open.mockRestore();
    clearRules();
    terminalRegistry.removeTerminalPaneState('watch-row');
  }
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

const IMPROVE = 'Copy a prompt for improving this Tool';

it('offers the improve prompt only when given one, confirming a copy and reporting a failure', async () => {
  render();
  expect(button(IMPROVE)).toBeNull();
  props = { ...props, terminalRole: 'tool', onCopyImprovePrompt: vi.fn(async () => {}) };
  render();
  await click(IMPROVE);
  expect(props.onCopyImprovePrompt).toHaveBeenCalledOnce();
  expect(button(IMPROVE).querySelector('[role="status"]')?.textContent).toBe('copied');
  props.onCopyImprovePrompt = vi.fn(async () => { throw new Error('Could not copy to clipboard'); });
  render();
  await click(IMPROVE);
  expect(container.querySelector('[data-context-diagnostic]')?.textContent).toBe('Could not copy to clipboard');
});

describe('a Tool\'s improve prompt', () => {
  const id = 'improve-tool';
  const params = { surfaceType: 'tool', command: 'node server.js', toolName: 'docs', toolRender: 'iframe', toolPort: 'announced',
    toolOrigin: { file: '/work/repo/dormouse.yml' }, cwd: '/work/repo' };
  let written: string[];
  let fails = false;
  beforeEach(() => {
    written = [];
    fails = false;
    Object.assign(getPlatform(), { writeClipboardText: vi.fn(async (text: string) => { if (fails) throw new Error('denied'); written.push(text); }) });
  });
  afterEach(() => {
    act(() => terminalRegistry.removeTerminalPaneState(id));
    clearToolAnnounce(id);
  });

  it('copies the builder\'s text for that Surface and nothing the running Tool said', async () => {
    // Everything a running Tool or its page can set: an announced path and name, a title, a reported directory.
    act(() => {
      recordToolAnnounce(id, parseToolAnnounce('serve;{"port":5173,"path":"/AnnouncedPath","name":"AnnouncedName"}')!);
      terminalRegistry.applyTerminalSemanticEvents(id, [
        { type: 'title', title: { title: 'TitleCandidate', source: 'osc2', updatedAt: 1 } },
        { type: 'cwd', cwd: cwdFromOsc7('file:///ReportedDirectory')! },
      ]);
    });
    expect(getToolAnnounce(id)).toMatchObject({ path: '/AnnouncedPath', name: 'AnnouncedName' });
    await act(async () => root.render(<TerminalContext id={id} mode="properties" tool params={params} />));
    expect(container.textContent).toContain('/ReportedDirectory');
    await click(IMPROVE);
    expect(written).toEqual([toolImprovePrompt(toolImproveFacts(id, params)!)]);
    expect(written[0]).toContain(`\`${id}\``);
    expect(written[0]).toContain('/work/repo/dormouse.yml');
    for (const leaked of ['AnnouncedPath', 'AnnouncedName', 'TitleCandidate', 'ReportedDirectory', '5173']) expect(written[0]).not.toContain(leaked);
    await click('Explain this title');
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain('TitleCandidate');
  });

  it('reports a clipboard failure in the context', async () => {
    fails = true;
    await act(async () => root.render(<TerminalContext id={id} mode="properties" tool params={params} />));
    await click(IMPROVE);
    expect(container.querySelector('[data-context-diagnostic]')?.textContent).toBe('Could not copy to clipboard');
  });

  it('is absent from a context with an aux terminal', async () => {
    await act(async () => root.render(<TerminalContext id={id} mode="properties" params={{ surfaceType: 'terminal', command: 'node server.js' }} />));
    expect(button(`Copy ${id}`)).not.toBeNull();
    expect(button(IMPROVE)).toBeNull();
  });
});

it('offers Keep open only for a preview slot, as a focusable button that keeps focus in the context', async () => {
  props = { ...props, terminalRole: 'tool', runningCommand: 'view a.md' };
  render();
  expect(button('Keep open')).toBeNull();
  props.onKeepPreview = vi.fn();
  render();
  const keep = button('Keep open');
  expect(keep.textContent).toBe('Keep open');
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
  for (const label of ['Open in system browser', 'Explain this title', 'Copy absolute path']) expect(button(label)).not.toBeNull();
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
  for (const label of ['Open in system browser', 'Explain this title', 'Copy absolute path']) expect(button(label)).toBeNull();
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

it('labels and answers the properties\' keys only when asked, in the label where it holds the key', async () => {
  props.placement = { side: 'top', available: ['top', 'bottom'], onChange: vi.fn() };
  const press = (key: string) => act(() => container.querySelector('[data-terminal-context]')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
  render();
  expect(container.textContent).not.toContain('[s]');
  press('t');
  expect(props.onTodo).not.toHaveBeenCalled();
  props.shortcuts = true;
  render();
  // A key in the label is marked there; any other follows the face.
  for (const [label, text] of [['Copy surface:3', '[s]urface:3'], ['Reveal in Finder', '[r]eveal in Finder'], ['Copy absolute path', '[c]'], ['Open in system browser', 'system browser[1]'], ['Show aux terminal', '[!]'], ['Place context at bottom', '[↓]'], ['Close terminal context', '[Esc]']] as const) {
    expect(button(label).textContent, label).toContain(text);
  }
  // The title explanation has no key.
  expect(button('Explain this title').textContent).toBe('debug title');
  const alerts = container.querySelector('[data-context-alerts]')!.textContent;
  expect(alerts).toContain('[T]ODO');
  expect(alerts).toContain('w[a]tch pnpm');
  press('t');
  expect(props.onTodo).toHaveBeenCalledOnce();
  press('a');
  expect(props.onWatch).toHaveBeenCalledOnce();
  press('d');
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  press('ArrowDown');
  expect(props.placement.onChange).toHaveBeenCalledWith('bottom');
  await act(async () => press('1'));
  expect(props.onPort).toHaveBeenCalledWith(port(5173), 'system');
  await click('Explain this title');
  // A disclosure keeps the keys from the controls under it.
  press('t');
  expect(props.onTodo).toHaveBeenCalledOnce();
  press('Escape');
  press('!');
  expect(props.onModeChange).toHaveBeenCalledWith('aux', true);
  // The terminal mode has no keys of its own.
  props.mode = 'aux';
  render();
  expect(container.textContent).not.toContain('[');
});

it('answers a symbol key printed under Option or AltGr, and no other modified key', () => {
  const press = (key: string, mods: Partial<Pick<KeyboardEventInit, 'altKey' | 'ctrlKey' | 'metaKey'>>) => act(() => container.querySelector('[data-terminal-context]')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods })));
  props.shortcuts = true;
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

it('shows the overflowed port actions in the row on `+`, and only then answers their keys', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  // Room for one action beside the trigger.
  const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function(this: HTMLElement) { return this.hasAttribute('data-port-actions') ? 250 : 0; });
  const offset = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100);
  const press = (key: string) => act(async () => { container.querySelector('[data-terminal-context]')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
  try {
    props.shortcuts = true;
    render();
    // With live keys the trigger is a button that names its key, not an unlabeled list.
    expect(container.querySelector('select[aria-label="More browser actions"]')).toBeNull();
    expect(button('More browser actions').textContent).toContain('[+]');
    expect(button('Open in iframe embed')).toBeNull();
    await press('2');
    expect(props.onPort).not.toHaveBeenCalled();
    await press('+');
    expect(button('More browser actions')).toBeNull();
    expect(button('Open in iframe embed').textContent).toContain('[2]');
    await press('2');
    expect(props.onPort).toHaveBeenCalledWith(port(5173), 'iframe');
  } finally { client.mockRestore(); offset.mockRestore(); vi.unstubAllGlobals(); }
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
  const show = (active: boolean) => act(async () => root.render(<WorkspaceActiveContext.Provider value={active}><TerminalContext id="hidden-source" mode="aux" /></WorkspaceActiveContext.Provider>));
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
  const show = (active: boolean) => act(async () => root.render(<WorkspaceActiveContext.Provider value={active}><TerminalContext id="hidden-source" mode="aux" /></WorkspaceActiveContext.Provider>));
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
