import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakePtyAdapter, setPlatform } from '../../lib/platform';
import { closeBrowserSurface } from './agent-browser-surface-controller';
import { installPaneWebview } from './wall-test-utils';
import { acquireWebviewTabs, closeWebviewTabs, forgetAllWebviewTabs, releaseWebviewTabs } from './webview-tabs';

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
  it('are the tabs params name, the active one on the Surface id or the view `activeView` names, the rest numbered past it', () => {
    expect(ids(acquireWebviewTabs(ID, params()))).toEqual([`${ID}#1`, `${ID}*`, `${ID}#2`]);
    forgetAllWebviewTabs();
    expect(ids(acquireWebviewTabs(ID, params({ activeView: `${ID}#5` })))).toEqual([`${ID}#6`, `${ID}#5*`, `${ID}#7`]);
    // A view id naming no view of this Surface's adopts nothing.
    for (const activeView of ['surface:other#3', `${ID}#x`, `${ID}#0`, `${ID}x#1`, 7]) {
      forgetAllWebviewTabs();
      expect(ids(acquireWebviewTabs(ID, params({ activeView })))[1]).toBe(`${ID}*`);
    }
    forgetAllWebviewTabs();
    expect(acquireWebviewTabs(ID, { url: A }).snapshot()).toEqual([{ tabId: ID, target: A, url: A, title: null, active: true }]);
  });

  it('are the same tabs wherever the Surface is shown again, until it closes', () => {
    const tabs = acquireWebviewTabs(ID, params());
    tabs.open('about:blank');
    expect(acquireWebviewTabs(ID, { url: A })).toBe(tabs);
    closeWebviewTabs(ID, {});
    expect(acquireWebviewTabs(ID, { url: A })).not.toBe(tabs);
  });

  it('open a new tab last and active, select, and close a tab and its view, the right neighbour, else the left, taking over', () => {
    const tabs = acquireWebviewTabs(ID, params());
    tabs.open('about:blank');
    expect(ids(tabs)).toEqual([`${ID}#1`, ID, `${ID}#2`, `${ID}#3*`]);
    expect(tabs.active()).toMatchObject({ url: 'about:blank', title: null });

    tabs.select(ID);
    tabs.close(ID);
    expect(pane.of('close')).toEqual([['close', ID]]);
    expect(ids(tabs)).toEqual([`${ID}#1`, `${ID}#2*`, `${ID}#3`]);
    tabs.close(`${ID}#3`);
    expect(ids(tabs)).toEqual([`${ID}#1`, `${ID}#2*`]);
    tabs.close(`${ID}#2`);
    expect(ids(tabs)).toEqual([`${ID}#1*`]);
    // The last tab never closes.
    tabs.close(`${ID}#1`);
    expect(ids(tabs)).toEqual([`${ID}#1*`]);
    expect(pane.of('close')).toHaveLength(3);
    // A closed tab's view id is never reused.
    tabs.open('about:blank');
    expect(ids(tabs)).toEqual([`${ID}#1`, `${ID}#4*`]);
  });

  it('name in params the tabs a relaunch reopens, a blank active tab\'s left neighbour active, and the view a move adopts', () => {
    const tabs = acquireWebviewTabs(ID, params());
    expect(tabs.params()).toEqual({ url: B, tabs: [A, B, C], activeTab: 1, activeView: undefined });
    tabs.select(`${ID}#2`);
    expect(tabs.params()).toEqual({ url: C, tabs: [A, B, C], activeTab: 2, activeView: `${ID}#2` });
    tabs.open('about:blank');
    expect(tabs.params()).toEqual({ url: C, tabs: [A, B, C], activeTab: 2, activeView: `${ID}#2` });
    tabs.close(`${ID}#1`);
    tabs.close(ID);
    expect(tabs.params()).toEqual({ url: C, tabs: undefined, activeTab: undefined, activeView: `${ID}#2` });

    forgetAllWebviewTabs();
    expect(acquireWebviewTabs(ID, { url: '' }).params()).toEqual({});
  });

  it('hear each view\'s page, a non-http(s) one shown but never where the tab reopens, and nothing of another Surface\'s', () => {
    const tabs = acquireWebviewTabs(ID, params());
    pane.emit(page(`${ID}#1`, 'https://a.test/next', 'Next'));
    pane.emit(page(`${ID}#2`, 'about:blank'));
    pane.emit(page('surface:other', 'https://other.test/'));
    expect(tabs.snapshot().map(({ url, title, target }) => [url, title, target])).toEqual([
      ['https://a.test/next', 'Next', 'https://a.test/next'],
      [B, null, B],
      ['about:blank', null, C],
    ]);
  });

  it('answer no to a dialog from a view nobody shows, and hand one to the panel that listens', () => {
    const tabs = acquireWebviewTabs(ID, params());
    const handler = vi.fn();
    const stop = tabs.listen(ID, handler);
    const dialog = (id: string) => ({ id, kind: 'dialog' as const, dialog: 'confirm' as const, message: 'Sure?', origin: 'a.test' });
    pane.emit(dialog(ID));
    pane.emit(dialog(`${ID}#1`));
    pane.emit(dialog('surface:other'));
    expect(handler).toHaveBeenCalledExactlyOnceWith(dialog(ID));
    expect(pane.of('answer')).toEqual([['answer', `${ID}#1`, false, undefined]]);
    stop();
    pane.emit(dialog(ID));
    expect(pane.of('answer').at(-1)).toEqual(['answer', ID, false, undefined]);
  });

  it('close every view with the Surface, or the one params name when none was shown here', async () => {
    acquireWebviewTabs(ID, params()).open('about:blank');
    await closeBrowserSurface(ID, params());
    expect(pane.of('close')).toEqual([['close', `${ID}#1`], ['close', ID], ['close', `${ID}#2`], ['close', `${ID}#3`]]);

    pane.calls.length = 0;
    await closeBrowserSurface(ID, params({ activeView: `${ID}#4` }));
    expect(pane.of('close')).toEqual([['close', `${ID}#4`]]);
    // Another renderer has no view to close.
    pane.calls.length = 0;
    await closeBrowserSurface(ID, params({ renderMode: 'iframe' }));
    expect(pane.of('close')).toEqual([]);
  });

  it('keep only the view a move to another window adopts, and stop hearing every view', () => {
    const tabs = acquireWebviewTabs(ID, params());
    tabs.select(`${ID}#2`);
    tabs.open('about:blank');
    releaseWebviewTabs(ID);
    expect(pane.of('close')).toEqual([['close', `${ID}#1`], ['close', ID], ['close', `${ID}#3`]]);
    pane.emit({ id: `${ID}#2`, kind: 'dialog', dialog: 'alert', message: '', origin: '' });
    expect(pane.of('answer')).toEqual([]);
    expect(acquireWebviewTabs(ID, params())).not.toBe(tabs);
  });
});
