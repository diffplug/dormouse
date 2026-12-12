import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakePtyAdapter, setPlatform } from '../../lib/platform';
import { closeBrowserSurface } from './agent-browser-surface-controller';
import { installPaneWebview } from './wall-test-utils';
import { acquireWebviewTabs, closeWebviewTabs, forgetAllWebviewTabs, forgetWebviewTabs } from './webview-tabs';

const ID = 'surface:web';
const [A, B, C] = ['https://a.test/', 'https://b.test/', 'https://c.test/'];
const params = (extra: Record<string, unknown> = {}) => ({ surfaceType: 'browser', renderMode: 'webview', url: B, tabs: [A, B, C], activeTab: 1, ...extra });

let pane: ReturnType<typeof installPaneWebview>;

beforeEach(() => {
  const platform = new FakePtyAdapter();
  setPlatform(platform);
  pane = installPaneWebview(platform);
});

afterEach(() => forgetAllWebviewTabs());

/** Tab ids in strip order, the active one starred. */
const ids = (tabs = acquireWebviewTabs(ID, {})) => tabs.snapshot().map((tab) => `${tab.tabId}${tab.active ? '*' : ''}`);
const page = (id: string, url: string, title = '') => ({ id, kind: 'page' as const, url, title, canGoBack: false, canGoForward: false, loading: false });

describe('a webview Surface\'s tabs', () => {
  it('are the tabs params name, each on the view `views` gives it, else numbered from 1', () => {
    expect(ids(acquireWebviewTabs(ID, params()))).toEqual([`${ID}#1`, `${ID}#2*`, `${ID}#3`]);
    forgetAllWebviewTabs();
    const tabs = acquireWebviewTabs(ID, params({ views: [5, 2, 9] }));
    tabs.open();
    expect(ids(tabs)).toEqual([`${ID}#5`, `${ID}#2`, `${ID}#9`, `${ID}#10*`]);
    // Off the persisted blob: anything but a distinct positive integer per tab names no view.
    for (const views of [[1, 2], [1, 1, 2], [0, 1, 2], [1.5, 2, 3], ['1', 2, 3], 'x']) {
      forgetAllWebviewTabs();
      expect(ids(acquireWebviewTabs(ID, params({ views })))).toEqual([`${ID}#1`, `${ID}#2*`, `${ID}#3`]);
    }
    forgetAllWebviewTabs();
    expect(acquireWebviewTabs(ID, { url: A }).snapshot()).toEqual([{ tabId: `${ID}#1`, n: 1, target: A, url: A, title: null, active: true, still: null }]);
  });

  it('are the same tabs wherever the Surface is shown again, until it closes', () => {
    const tabs = acquireWebviewTabs(ID, params());
    tabs.open();
    expect(acquireWebviewTabs(ID, { url: A })).toBe(tabs);
    closeWebviewTabs(ID, {});
    expect(acquireWebviewTabs(ID, { url: A })).not.toBe(tabs);
  });

  it('open a new tab last and active, select, and close a tab and its view, the right neighbour, else the left, taking over', () => {
    const tabs = acquireWebviewTabs(ID, params());
    tabs.open();
    expect(ids(tabs)).toEqual([`${ID}#1`, `${ID}#2`, `${ID}#3`, `${ID}#4*`]);
    expect(tabs.snapshot().at(-1)).toMatchObject({ url: 'about:blank', title: null });

    tabs.select(`${ID}#2`);
    tabs.close(`${ID}#2`);
    expect(pane.of('close')).toEqual([['close', `${ID}#2`]]);
    expect(ids(tabs)).toEqual([`${ID}#1`, `${ID}#3*`, `${ID}#4`]);
    tabs.close(`${ID}#4`);
    expect(ids(tabs)).toEqual([`${ID}#1`, `${ID}#3*`]);
    tabs.close(`${ID}#3`);
    expect(ids(tabs)).toEqual([`${ID}#1*`]);
    // The last tab never closes.
    tabs.close(`${ID}#1`);
    expect(ids(tabs)).toEqual([`${ID}#1*`]);
    expect(pane.of('close')).toHaveLength(3);
    // A closed tab's view id is never reused.
    tabs.open();
    expect(ids(tabs)).toEqual([`${ID}#1`, `${ID}#5*`]);
  });

  it('name in params the tabs a relaunch reopens and their views, a blank active tab\'s left neighbour active', () => {
    const tabs = acquireWebviewTabs(ID, params());
    expect(tabs.params()).toEqual({ url: B, tabs: [A, B, C], activeTab: 1, views: [1, 2, 3] });
    tabs.select(`${ID}#3`);
    expect(tabs.params()).toEqual({ url: C, tabs: [A, B, C], activeTab: 2, views: [1, 2, 3] });
    tabs.open();
    expect(tabs.params()).toEqual({ url: C, tabs: [A, B, C], activeTab: 2, views: [1, 2, 3] });
    tabs.close(`${ID}#1`);
    tabs.close(`${ID}#2`);
    expect(tabs.params()).toEqual({ url: C, tabs: undefined, activeTab: undefined, views: [3] });
    const saved = { ...params(), ...tabs.params() };
    tabs.close(`${ID}#3`);
    Object.assign(saved, tabs.params());
    forgetAllWebviewTabs();
    expect(acquireWebviewTabs(ID, saved).snapshot().map(tab => tab.target)).toEqual(['about:blank']);

    forgetAllWebviewTabs();
    expect(acquireWebviewTabs(ID, { url: '' }).params()).toEqual({});
  });

  it('move a tab to a new place, keeping its view and the active tab, and name the new order in params', () => {
    const tabs = acquireWebviewTabs(ID, params());
    tabs.move(`${ID}#1`, 2);
    expect(ids(tabs)).toEqual([`${ID}#2*`, `${ID}#3`, `${ID}#1`]);
    expect(tabs.params()).toEqual({ url: B, tabs: [B, C, A], activeTab: 0, views: [2, 3, 1] });
    tabs.move(`${ID}#2`, 1);
    expect(ids(tabs)).toEqual([`${ID}#3`, `${ID}#2*`, `${ID}#1`]);
    const snapshot = tabs.snapshot();
    tabs.move(`${ID}#2`, 1);
    expect(tabs.snapshot()).toBe(snapshot);
    expect(pane.of('close')).toEqual([]);
  });

  it('hear each view\'s page, a non-http(s) one shown but never where the tab reopens, and nothing of another Surface\'s', () => {
    const tabs = acquireWebviewTabs(ID, params());
    pane.emit(page(`${ID}#1`, 'https://a.test/next', 'Next'));
    pane.emit(page(`${ID}#3`, 'about:blank'));
    pane.emit(page('surface:other#2', 'https://other.test/'));
    expect(tabs.snapshot().map(({ url, title, target }) => [url, title, target])).toEqual([
      ['https://a.test/next', 'Next', 'https://a.test/next'],
      [B, null, B],
      ['about:blank', null, C],
    ]);
  });

  it('know which views are open here, until one closes or its page ends', async () => {
    const tabs = acquireWebviewTabs(ID, params());
    await Promise.all([1, 2, 3].map((n) => tabs.openView(`${ID}#${n}`, A)));
    expect([1, 2, 3].map((n) => tabs.isOpen(`${ID}#${n}`))).toEqual([true, true, true]);
    tabs.closeView(`${ID}#1`);
    pane.emit({ id: `${ID}#2`, kind: 'crashed' });
    expect([1, 2, 3].map((n) => tabs.isOpen(`${ID}#${n}`))).toEqual([false, false, true]);
  });

  it('answer no to a dialog from a view nobody shows, and hand one to the panel that listens', () => {
    const tabs = acquireWebviewTabs(ID, params());
    const handler = vi.fn();
    const stop = tabs.onViewEvent(`${ID}#2`, handler);
    const dialog = (id: string) => ({ id, kind: 'dialog' as const, dialog: 'confirm' as const, message: 'Sure?', origin: 'a.test' });
    pane.emit(dialog(`${ID}#2`));
    pane.emit(dialog(`${ID}#1`));
    // A view no Surface here has: one a move left for another window to adopt.
    pane.emit(dialog('surface:other#1'));
    expect(handler).toHaveBeenCalledExactlyOnceWith(dialog(`${ID}#2`));
    expect(pane.of('answer')).toEqual([['answer', `${ID}#1`, false, undefined], ['answer', 'surface:other#1', false, undefined]]);
    stop();
    pane.emit(dialog(`${ID}#2`));
    expect(pane.of('answer').at(-1)).toEqual(['answer', `${ID}#2`, false, undefined]);
  });

  it('close every view with the Surface, or those params name when none was shown here', async () => {
    acquireWebviewTabs(ID, params()).open();
    await closeBrowserSurface(ID, params());
    expect(pane.of('close')).toEqual([['close', `${ID}#1`], ['close', `${ID}#2`], ['close', `${ID}#3`], ['close', `${ID}#4`]]);

    pane.calls.length = 0;
    await closeBrowserSurface(ID, params({ views: [4, 7, 9] }));
    expect(pane.of('close')).toEqual([['close', `${ID}#4`], ['close', `${ID}#7`], ['close', `${ID}#9`]]);
    // Another renderer has no view to close.
    pane.calls.length = 0;
    await closeBrowserSurface(ID, params({ renderMode: 'iframe' }));
    expect(pane.of('close')).toEqual([]);
  });

  it('close nothing on a move to another window, whose tabs name the same views', () => {
    const tabs = acquireWebviewTabs(ID, params({ views: [4, 7, 9] }));
    tabs.select(`${ID}#9`);
    tabs.open();
    forgetWebviewTabs(ID);
    expect(pane.of('close')).toEqual([]);
    const moved = acquireWebviewTabs(ID, { ...params(), ...tabs.params() });
    expect(moved).not.toBe(tabs);
    expect(ids(moved)).toEqual([`${ID}#4`, `${ID}#7`, `${ID}#9*`]);
  });
});
