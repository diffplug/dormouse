/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExternalLinkModalHost } from './ExternalLinkModalHost';
import type { DorControlResult } from 'dor/protocol';
import { clearExternalLinkConfirmation, confirmLinkOpen, getExternalLinkConfirmationSnapshot, requestExternalLinkConfirmation } from '../lib/external-link-confirmation';

const mocks = vi.hoisted(() => ({ open: vi.fn(), toolControl: vi.fn(), openPane: vi.fn(), showOpenPage: vi.fn(), confirm: () => {}, opensOtherApps: undefined as false | undefined, paneWebview: undefined as object | undefined, browsers: false }));
vi.mock('../lib/platform', async (original) => {
  const platform = () => ({ openExternal: mocks.open, toolControl: mocks.toolControl, opensOtherApps: mocks.opensOtherApps, paneWebview: mocks.paneWebview,
    // VS Code's renderers: an iframe through its proxy, and both providers' browsers.
    ...mocks.browsers ? { createIframeProxyUrl: () => {}, browser: () => {}, browserProviders: ['agent-browser', 'playwright'] } : {} });
  return { ...await original<object>(), getPlatform: platform, getPlatformOrNull: platform };
});
vi.mock('./wall/wall-context', async (original) => {
  const { createContext } = await import('react');
  return { ...await original<object>(), WallActionsContext: createContext({ onOpenBrowserPane: mocks.openPane, onShowOpenPage: mocks.showOpenPage }) };
});
vi.mock('./wall/wall-handles', () => ({ wallHandleOwning: (id: string) => id === 'aux' ? null : {} }));
vi.mock('../lib/aux-terminal', () => ({ auxParentOf: (id: string) => id === 'aux' ? 'pane-a' : undefined }));
vi.mock('./ExternalLinkModal', async (original) => {
  const real = await original<typeof import('./ExternalLinkModal')>();
  return {
    ExternalLinkModal: (props: Parameters<typeof real.ExternalLinkModal>[0]) => {
      mocks.confirm = props.onConfirm;
      return <real.ExternalLinkModal {...props} />;
    },
  };
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
/** The dialog a click on a link raises at once, as `activateTerminalLink` does. */
const clickLink = (uri: string, text = '', from?: { surfaceId: string; cwd?: string }) => requestExternalLinkConfirmation(uri, text, from, true);
type Request = { method: string; params: Record<string, unknown>; surfaceId: string; respond: (result: DorControlResult) => void };
let requests: Request[];
const capture = (event: Event) => requests.push((event as CustomEvent<Request>).detail);
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  mocks.open.mockReset();
  mocks.openPane.mockReset();
  mocks.showOpenPage.mockReset().mockReturnValue(false);
  mocks.opensOtherApps = undefined;
  mocks.paneWebview = undefined;
  mocks.browsers = false;
  requests = [];
  window.addEventListener('dormouse:control-request', capture);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<ExternalLinkModalHost />));
});
afterEach(() => {
  window.removeEventListener('dormouse:control-request', capture);
  act(() => root.unmount());
  clearExternalLinkConfirmation();
  container.remove();
});

it('offers no open action for deceptive text, focuses copy, and rejects even a stale confirmation callback', () => {
  act(() => clickLink('https://evil.example/', 'https://trusted.example/'));
  expect(hasOpenButton()).toBe(false);
  expect(label(document.activeElement)).toBe('Copy deceptive URL to clipboard');
  act(() => mocks.confirm());
  expect(mocks.open).not.toHaveBeenCalled();
});

it('brings forward a page a browser pane already shows, deceptive text or not, without asking', () => {
  mocks.showOpenPage.mockImplementation((url: string) => url === 'https://evil.example/');
  act(() => clickLink('https://evil.example/', 'https://trusted.example/'));
  expect(mocks.showOpenPage).toHaveBeenCalledWith('https://evil.example/', true);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(getExternalLinkConfirmationSnapshot()).toBeNull();
  act(() => clickLink('https://other.example/'));
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  // A click that may have meant only to focus its pane leaves the focus where it is.
  act(() => clearExternalLinkConfirmation());
  act(() => requestExternalLinkConfirmation('https://evil.example/', 'see here'));
  expect(mocks.showOpenPage).toHaveBeenLastCalledWith('https://evil.example/', false);
});

it('opens an ordinary URL only after the user confirms', () => {
  act(() => clickLink('https://trusted.example/'));
  expect(mocks.open).not.toHaveBeenCalled();
  act(() => button('Open URL in system browser').click());
  expect(mocks.open).toHaveBeenCalledWith('https://trusted.example/');
});

// A host refusing the click's open raises it later, when the user may be typing elsewhere.
it('starts on a filled Cancel when raised after the click rather than by it, its choices still numbered', () => {
  act(() => requestExternalLinkConfirmation('https://trusted.example/'));
  expect(label(document.activeElement)).toBe('Cancel');
  expect(label(document.querySelector('[role="dialog"] button.bg-header-active-bg'))).toBe('Cancel');
  press('1');
  expect(mocks.open).toHaveBeenCalledWith('https://trusted.example/');
});

it('names the scheme of a link that opens another app, starts on Cancel, and opens only on an explicit confirm', () => {
  act(() => clickLink('vscode://file/repo/src/App.tsx:4', 'open in editor'));
  const title = document.getElementById('external-link-modal-title')!;
  expect(title.textContent).toBe('This link opens another app: vscode: — open in editor');
  expect(document.body.textContent).toContain('registered for vscode: links');
  expect(label(document.activeElement)).toBe('Cancel');
  // Only the button Enter presses is filled.
  expect([...document.querySelectorAll('[role="dialog"] button.bg-header-active-bg')].map(label)).toEqual(['Cancel']);
  act(() => (document.activeElement as HTMLButtonElement).click());
  expect(mocks.open).not.toHaveBeenCalled();
  act(() => clickLink('vscode://file/repo/src/App.tsx:4', 'open in editor'));
  expect(label(document.querySelector('[data-modal-key="1"]'))).toBe('Open vscode://');
  press('1');
  expect(mocks.open).toHaveBeenCalledWith('vscode://file/repo/src/App.tsx:4');
});

it('offers no open for another app\'s link on a host that cannot hand one over', () => {
  mocks.opensOtherApps = false;
  act(() => clickLink('vscode://file/repo/src/App.tsx:4', 'open in editor'));
  expect(hasOpenButton()).toBe(false);
  expect(document.body.textContent).toContain('This app cannot hand vscode: links to another app.');
  act(() => mocks.confirm());
  expect(mocks.open).not.toHaveBeenCalled();
  act(() => clearExternalLinkConfirmation());
  act(() => clickLink('https://trusted.example/'));
  expect(hasOpenButton()).toBe(true);
  // `tel:` hands off to another app, but standalone's opener admits it.
  act(() => clearExternalLinkConfirmation());
  act(() => clickLink('tel:5551234'));
  expect(hasOpenButton()).toBe(true);
  act(() => mocks.confirm());
  expect(mocks.open).toHaveBeenCalledWith('tel:5551234');
});

it('keeps the dialog open with the refusal its host\'s opener answers', async () => {
  mocks.open.mockResolvedValue('Scope not allowed');
  act(() => clickLink('https://trusted.example/'));
  await act(async () => button('Open URL in system browser').click());
  expect(alertText()).toBe('Scope not allowed');
  expect(getExternalLinkConfirmationSnapshot()).not.toBeNull();
});

it('shows an other-app link\'s own text only when it is a plain label, never the URL again', () => {
  const title = () => document.getElementById('external-link-modal-title')!.textContent;
  act(() => clickLink('vscode://file/repo/README.md', 'Open README'));
  expect(title()).toBe('This link opens another app: vscode: — Open README');
  act(() => clearExternalLinkConfirmation());
  act(() => clickLink('vscode://file/repo/README.md', 'vscode://file/repo/README.md'));
  expect(title()).toBe('This link opens another app: vscode:');
});

it('shows the target as it opens, not as the program printed it', () => {
  act(() => clickLink('https://\u0430pple.com/login', 'Apple support'));
  expect(document.body.textContent).toContain('https://xn--pple-43d.com/login');
  act(() => clearExternalLinkConfirmation());
  act(() => clickLink('https://evil.example\\@google.com/', 'Google'));
  expect(document.body.textContent).toContain('https://evil.example/@google.com/');
});

it('keeps the plain dialog for http, https, and mailto', () => {
  for (const uri of ['http://trusted.example/', 'https://trusted.example/', 'mailto:team@trusted.example']) {
    act(() => clickLink(uri));
    expect(document.getElementById('external-link-modal-title')!.textContent).toBe('Confirm open');
    act(() => clearExternalLinkConfirmation());
  }
});

it('refuses a Windows handler that runs code from a link, with no open action even if confirmed', () => {
  act(() => clickLink('ms-msdt:x'));
  expect(hasOpenButton()).toBe(false);
  expect(document.body.textContent).toContain('ms-msdt: links can run code on this computer');
  act(() => mocks.confirm());
  expect(mocks.open).not.toHaveBeenCalled();
});

it('rejects confirmation of a blocked URI', () => {
  act(() => clickLink('javascript:alert(1)'));
  act(() => mocks.confirm());
  expect(mocks.open).not.toHaveBeenCalled();
});

it('blocks a URL carrying a format character and shows its title and URL with every hidden character escaped', () => {
  act(() => clickLink('https://trusted.example/\u202ecod.exe', 'see \u200bthe report'));
  expect(hasOpenButton()).toBe(false);
  expect(document.body.textContent).toContain('https://trusted.example/\\u202ecod.exe');
  expect(document.body.textContent).not.toMatch(/[\u200b\u202e]/);
  act(() => mocks.confirm());
  expect(mocks.open).not.toHaveBeenCalled();
  act(() => clearExternalLinkConfirmation());
  act(() => clickLink('https://trusted.example/', 'see \u200bthe report'));
  expect(document.body.textContent).toContain('see \\u200bthe report');
});

const fileUri = 'file:///work/my%20report.md';
const source = { surfaceId: 'pane-a', cwd: '/work' };
const viewers = { handlers: [
  { tool: 'builtin:markdown', description: 'Rendered document', reason: 'built-in' },
  { tool: 'builtin:code', description: 'Source code', reason: 'built-in' },
], config: '/home/me/.config/dormouse/dormouse.yml' };
/** A button by its label, without the `[1]` / `[Esc]` key hints. */
const button = (text: string) => [...document.body.querySelectorAll('button')].find(button => label(button) === text)!;
const label = (element: Element | null) => element?.textContent?.replace(/\[[^\]]*\]/g, '').trim();
const hasOpenButton = () => [...document.body.querySelectorAll('button')].some(button => label(button)?.startsWith('Open '));
// Down and up: a keyed choice acts on its release.
const press = (key: string) => act(() => { const target = document.activeElement!; for (const type of ['keydown', 'keyup']) target.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true })); });
const alertText = () => document.body.querySelector('[role="alert"]')?.textContent;
const answer = async (request: Request, result: DorControlResult) => { await act(async () => request.respond(result)); };
const requestFile = async (lookup: DorControlResult = { ok: true, result: viewers }) => {
  act(() => clickLink(fileUri, '[Image #2]', source));
  await answer(requests[0], lookup);
};

it('opens an aux link beside its parent with the original caller and directory', async () => {
  act(() => clickLink(fileUri, '[Image #2]', { surfaceId: 'aux', cwd: '/other' }));
  await answer(requests[0], { ok: true, result: viewers });
  await act(async () => { press('1'); });
  expect(requests[1]).toMatchObject({ surfaceId: 'aux', method: 'surface.tool', params: { file: fileUri, surface: 'pane-a', cwd: '/other' } });
  await answer(requests[1], { ok: true });
});

it('loads the picker candidates without opening, then opens the default in the originating Session', async () => {
  act(() => clickLink(fileUri, '[Image #2]', source));
  // Still looking: no number answers, and Enter is Cancel's.
  expect(document.querySelector('[data-modal-key]')).toBeNull();
  press('1');
  expect(requests).toHaveLength(1);
  expect(label(document.activeElement)).toBe('Cancel');
  await answer(requests[0], { ok: true, result: viewers });
  // Enter stays Cancel's as the list arrives; the numbers now answer.
  expect(label(document.activeElement)).toBe('Cancel');
  expect(requests).toEqual([expect.objectContaining({ surfaceId: 'pane-a', method: 'tool.openHandlers', params: { target: fileUri, cwd: '/work' } })]);
  expect(document.body.textContent).toContain('Rendered document');
  press('1');
  expect(requests[1]).toMatchObject({ surfaceId: 'pane-a', method: 'surface.tool', terminalLink: true, params: { file: fileUri, surface: 'pane-a', cwd: '/work' } });
  expect(requests[1].params).not.toHaveProperty('tool');
  expect(mocks.open).not.toHaveBeenCalled();
  expect(getExternalLinkConfirmationSnapshot()).not.toBeNull();
  await answer(requests[1], { ok: true });
  expect(getExternalLinkConfirmationSnapshot()).toBeNull();
});

it('opens another candidate explicitly, keeps failures visible, and allows retry', async () => {
  await requestFile();
  expect(document.body.textContent).toContain('Source code');
  press('2');
  expect(requests[1].params.tool).toBe('builtin:code');
  act(() => mocks.confirm());
  press('1');
  expect(requests).toHaveLength(2);
  await answer(requests[1], { ok: false, error: 'File no longer exists' });
  expect(alertText()).toBe('File no longer exists');
  expect(getExternalLinkConfirmationSnapshot()).not.toBeNull();
  act(() => button('Open in builtin:codeSource code (built-in)').click());
  expect(requests).toHaveLength(3);
});

it('shows lookup rejection and never falls back to the external opener', async () => {
  await requestFile({ ok: false, error: 'Not a local file URL' });
  expect(alertText()).toBe('Not a local file URL');
  act(() => button('Open file').click());
  await answer(requests[1], { ok: false, error: 'Not a local file URL' });
  expect(alertText()).toBe('Not a local file URL');
  expect(mocks.open).not.toHaveBeenCalled();
});

it('ignores an old launch result and old callback after a new link replaces the dialog', async () => {
  await requestFile();
  const oldConfirm = mocks.confirm;
  press('1');
  act(() => clickLink('https://example.com/'));
  await act(async () => { oldConfirm(); requests[1].respond({ ok: true }); });
  expect(getExternalLinkConfirmationSnapshot()?.uri).toBe('https://example.com/');
  expect(requests).toHaveLength(2);
  expect(mocks.open).not.toHaveBeenCalled();
});

it('ignores a late viewer lookup after cancellation', async () => {
  act(() => clickLink(fileUri, '[Image #2]', source));
  act(() => button('Cancel').click());
  await answer(requests[0], { ok: false, error: 'late error' });
  expect(getExternalLinkConfirmationSnapshot()).toBeNull();
  expect(alertText()).toBeUndefined();
  expect(requests).toHaveLength(1);
});

it('does not inspect or open files hidden behind deceptive link text', () => {
  act(() => clickLink(fileUri, 'https://trusted.example/', source));
  act(() => mocks.confirm());
  expect(mocks.open).not.toHaveBeenCalled();
  expect(requests).toHaveLength(0);
});

it('explains a file link with no originating terminal instead of passing it to the OS', () => {
  act(() => clickLink(fileUri));
  act(() => button('Open file').click());
  expect(alertText()).toContain('originating terminal');
  expect(mocks.open).not.toHaveBeenCalled();
  expect(requests).toHaveLength(0);
});

describe('a terminal\'s web link', () => {
  const rows = () => [...document.querySelectorAll('[data-modal-key]')].map(label);

  it('numbers every place this host can open the page, a pane beside its terminal first', () => {
    mocks.paneWebview = {};
    act(() => clickLink('https://trusted.example/', '', source));
    expect(rows()).toEqual(['Open in native webview', 'Open in system browser']);
    act(() => clearExternalLinkConfirmation());
    mocks.paneWebview = undefined;
    mocks.browsers = true;
    act(() => clickLink('http://trusted.example/', '', source));
    expect(rows()).toEqual(['Open in iframe embed', 'Open in agent-browser screencast', 'Open in agent-browser popout',
      'Open in playwright screencast', 'Open in playwright popout', 'Open in system browser']);
    // The iframe cannot show an https page.
    act(() => clearExternalLinkConfirmation());
    act(() => clickLink('https://trusted.example/', '', source));
    expect(rows()[0]).toBe('Open in agent-browser screencast');
  });

  it('opens beside its terminal in the renderer chosen, an aux terminal\'s beside its parent, keeping a refusal visible', async () => {
    mocks.paneWebview = {};
    mocks.openPane.mockImplementationOnce(() => { throw new Error('surface \'pane-a\' is not visible'); });
    act(() => clickLink('https://trusted.example/', '', { surfaceId: 'aux' }));
    // Enter presses the focused default.
    expect(document.activeElement).toBe(document.querySelector('[data-modal-key="1"]'));
    await act(async () => (document.activeElement as HTMLButtonElement).click());
    expect(mocks.openPane).toHaveBeenCalledWith('pane-a', 'https://trusted.example/', 'webview');
    expect(alertText()).toBe('surface \'pane-a\' is not visible');
    await act(async () => press('1'));
    expect(getExternalLinkConfirmationSnapshot()).toBeNull();
    mocks.paneWebview = undefined;
    mocks.browsers = true;
    act(() => clickLink('http://trusted.example/', '', source));
    await act(async () => press('3'));
    expect(mocks.openPane).toHaveBeenLastCalledWith('pane-a', 'http://trusted.example/', 'agent-browser-popout');
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it('opens in the system browser when chosen, or with no terminal to open beside', () => {
    mocks.paneWebview = {};
    act(() => clickLink('https://trusted.example/', '', source));
    press('2');
    expect(mocks.open).toHaveBeenCalledWith('https://trusted.example/');
    expect(mocks.openPane).not.toHaveBeenCalled();
    act(() => clearExternalLinkConfirmation());
    act(() => clickLink('https://trusted.example/'));
    expect(document.body.querySelector('[data-modal-key="2"]')).toBeNull();
    act(() => button('Open URL in system browser').click());
    expect(mocks.open).toHaveBeenCalledTimes(2);
  });

  it('keeps mailto in the system opener', () => {
    mocks.paneWebview = {};
    act(() => clickLink('mailto:me@example.com', '', source));
    expect(document.body.querySelector('[data-modal-key="2"]')).toBeNull();
    act(() => button('Open email').click());
    expect(mocks.open).toHaveBeenCalledWith('mailto:me@example.com');
  });
});

describe('a document link\'s confirmation', () => {
  const path = '/elsewhere/page.html';
  const ask = (signal?: AbortSignal) => {
    let answer!: Promise<boolean>;
    act(() => { answer = confirmLinkOpen(path, 'document', signal); });
    return answer;
  };

  it('shows the full path and answers yes only on an explicit open, opening nothing itself', async () => {
    const answer = ask();
    expect(document.body.textContent).toContain(path);
    expect(label(document.activeElement)).toBe('Cancel');
    // A Tool can raise this one unasked: it starts on Cancel, but its number still answers.
    press('1');
    expect(await answer).toBe(true);
    expect(getExternalLinkConfirmationSnapshot()).toBeNull();
    expect(mocks.open).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

  it('answers no on cancel, on another link replacing it, and on abort', async () => {
    const cancelled = ask();
    act(() => button('Cancel').click());
    expect(await cancelled).toBe(false);

    const replaced = ask();
    act(() => clickLink('https://example.com/'));
    expect(await replaced).toBe(false);
    act(() => clearExternalLinkConfirmation());

    const controller = new AbortController();
    const aborted = ask(controller.signal);
    act(() => controller.abort());
    expect(await aborted).toBe(false);
    expect(getExternalLinkConfirmationSnapshot()).toBeNull();
  });
});
