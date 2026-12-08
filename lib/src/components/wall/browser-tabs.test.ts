import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentBrowserTab } from '../../lib/agent-browser-tab';
import { getAgentBrowserScreenController } from './agent-browser-screen';
import type { TabCommand } from '../../lib/platform/types';
import { _reopenRecordsForTesting, _resetReopenStackForTesting } from '../../lib/reopen-stack';
import { subscribeDevServerRescan } from './agent-browser-ports';
import { closeTab, dispatchTabChord, runTabCommand, tabChord } from './browser-tabs';
import { registerStubScreen } from './wall-test-utils';
import cases from './tab-chord-cases.json';

type Chord = Partial<{ key: string; code: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }>;
const press = (chord: Chord) => ({ key: '', code: '', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...chord });
const letter = (l: string) => ({ key: l, code: `Key${l.toUpperCase()}` });
const digit = (d: number) => ({ key: String(d), code: `Digit${d}` });

describe('tabChord', () => {
  // Shared with the host's `tab_chord` test in standalone/src-tauri/src/pane_webview.rs:
  // macOS or not, modifiers, `key`, `code`, and the command or null. The
  // layout cases: Dvorak's T on QWERTY's K, Russian Е on the T key, AZERTY's & on 1.
  it.each(cases as [boolean, string, string, string, TabCommand | null][])('on macOS %s, %s %s (%s) is %s', (mac, mods, key, code, command) => {
    const held = (name: string) => mods.split('+').includes(name);
    expect(tabChord(press({ key, code, metaKey: held('meta'), ctrlKey: held('ctrl'), shiftKey: held('shift'), altKey: held('alt') }), mac)).toBe(command);
  });
});

describe('runTabCommand', () => {
  let dispose = () => {};
  afterEach(() => { dispose(); _resetReopenStackForTesting(); });
  /** Registers, replacing any registered before, so a case can try a second renderer. */
  function tabsOf(count: number, active: number, { open = true, urls = [] as string[] } = {}) {
    dispose();
    let tabs: AgentBrowserTab[] = Array.from({ length: count }, (_, i) => ({ tabId: `t${i + 1}`, title: null, url: urls[i] ?? `https://${i + 1}.example/`, active: i === active }));
    const select = vi.fn((tabId: string) => { tabs = tabs.map((tab) => ({ ...tab, active: tab.tabId === tabId })); });
    const close = vi.fn();
    const opened = vi.fn();
    const registration = registerStubScreen('pane-tabs', { tabs: { snapshot: () => tabs, select, close, reload: vi.fn(), ...(open ? { open: opened } : {}) } });
    const urlEditor = vi.fn();
    getAgentBrowserScreenController('pane-tabs')!.urlEditor = urlEditor;
    dispose = registration.dispose;
    return { select, close, open: opened, urlEditor, run: (command: TabCommand) => runTabCommand('pane-tabs', command) };
  }

  it('steps to the next and previous tab, wrapping at either end', () => {
    const { run, select } = tabsOf(3, 2);
    for (const command of ['next', 'next', 'prev', 'prev'] as const) run(command);
    expect(select.mock.calls.map(([id]) => id)).toEqual(['t1', 't2', 't1', 't3']);
  });

  it('selects the nth tab and the last, and nothing past the last or already active', () => {
    const { run, select } = tabsOf(3, 0);
    for (const command of [2, 4, 2, 'last'] as const) run(command);
    expect(select.mock.calls.map(([id]) => id)).toEqual(['t2', 't3']);
  });

  it('closes the active tab, never the last one', () => {
    const one = tabsOf(1, 0);
    one.run('close');
    one.run('next');
    expect(one.close).not.toHaveBeenCalled();
    expect(one.select).not.toHaveBeenCalled();
    const two = tabsOf(2, 1);
    two.run('close');
    expect(two.close).toHaveBeenCalledExactlyOnceWith('t2');
  });

  it('opens a tab into the header\'s URL editor, and runs nothing where the renderer offers none', () => {
    const tabbed = tabsOf(1, 0);
    expect(tabbed.run('open')).toBe(true);
    expect(tabbed.open).toHaveBeenCalledOnce();
    expect(tabbed.urlEditor).toHaveBeenCalledOnce();
    const tool = tabsOf(1, 0, { open: false });
    expect(tool.run('open')).toBe(false);
    expect(tool.urlEditor).not.toHaveBeenCalled();
    expect(runTabCommand('pane-none', 'next')).toBe(false);
  });

  it('drives the active page back, forward, and reload, which re-validates its port, tabs or none', () => {
    const rescan = vi.fn();
    const unsubscribe = subscribeDevServerRescan(rescan);
    tabsOf(2, 0);
    const page = getAgentBrowserScreenController('pane-tabs')!.chromeActions;
    for (const command of ['back', 'forward', 'reload'] as const) expect(runTabCommand('pane-tabs', command)).toBe(true);
    expect([page.back, page.forward, page.reload].map(fn => vi.mocked(fn).mock.calls.length)).toEqual([1, 1, 1]);
    expect(rescan).toHaveBeenCalledOnce();
    // An iframe's header buttons, which take this path too.
    dispose();
    dispose = registerStubScreen('pane-tabs').dispose;
    expect(runTabCommand('pane-tabs', 'back')).toBe(true);
    expect(getAgentBrowserScreenController('pane-tabs')!.chromeActions.back).toHaveBeenCalledOnce();
    unsubscribe();
  });

  it('records a tab the user closes for Reopen, by chord or from the strip', () => {
    const { run, close } = tabsOf(3, 1);
    run('close');
    closeTab('pane-tabs', 't3');
    expect(close.mock.calls.map(([id]) => id)).toEqual(['t2', 't3']);
    expect(_reopenRecordsForTesting()).toEqual([
      { kind: 'tab', closedAt: expect.any(Number), surfaceId: 'pane-tabs', url: 'https://3.example/' },
      { kind: 'tab', closedAt: expect.any(Number), surfaceId: 'pane-tabs', url: 'https://2.example/' },
    ]);
  });

  it('records no blank tab, none a renderer could not open again, and no last tab', () => {
    const blank = tabsOf(2, 0, { urls: ['about:blank'] });
    closeTab('pane-tabs', 't1');
    expect(blank.close).toHaveBeenCalledExactlyOnceWith('t1');
    const tool = tabsOf(2, 0, { open: false });
    closeTab('pane-tabs', 't1');
    expect(tool.close).toHaveBeenCalledExactlyOnceWith('t1');
    const last = tabsOf(1, 0);
    closeTab('pane-tabs', 't1');
    expect(last.close).not.toHaveBeenCalled();
    expect(_reopenRecordsForTesting()).toEqual([]);
  });

  it('runs a chord only where the pane takes them', () => {
    const tabbed = tabsOf(3, 0);
    expect(dispatchTabChord('pane-tabs', press({ metaKey: true, ...digit(9) }), true)).toBe(true);
    expect(dispatchTabChord('pane-tabs', press({ metaKey: true, ...letter('a') }), true)).toBe(false);
    expect(tabbed.select).toHaveBeenCalledExactlyOnceWith('t3');
    const tool = tabsOf(3, 0, { open: false });
    expect(dispatchTabChord('pane-tabs', press({ metaKey: true, ...digit(9) }), true)).toBe(false);
    expect(tool.select).not.toHaveBeenCalled();
    // A Tool's page keeps the page chords too, as its header offers no history.
    expect(dispatchTabChord('pane-tabs', press({ metaKey: true, ...letter('r') }), true)).toBe(false);
    expect(getAgentBrowserScreenController('pane-tabs')!.chromeActions.reload).not.toHaveBeenCalled();
  });
});
