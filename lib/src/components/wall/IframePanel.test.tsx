/**
 * @vitest-environment jsdom
 */
import { act, StrictMode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakePtyAdapter, getPlatform, setPlatform } from '../../lib/platform';
import type { IframeProxyResult, PlatformAdapter } from '../../lib/platform/types';
import type { PaneProps } from './pane-props';
import { runInNewContext } from 'node:vm';
import { iframeShim } from '../../host/iframe-proxy-rewrite';
import { PopupEscapeEmbedUrlContext } from '../../lib/iframe-policy';
import { IframePanel } from './IframePanel';
import { getAgentBrowserScreenController } from './agent-browser-screen';
import { focusSession } from '../../lib/terminal-registry';
import { PassthroughPaneIdContext, PaneWriteContext, WallActionsContext, type PaneWriteActions, type WallActions } from './wall-context';
import { installBrowserHost, installPaneWebview, stubWallActions as stubActions } from './wall-test-utils';
import { rememberBrowserProvider } from './BrowserProviderSwitch';
import { decideEditorClose } from '../../lib/tool-editor';
import { resetToolDirty } from '../../lib/tool-dirty-store';
import type { BurrowLink } from '../../lib/platform/types';
import { activeAllowedNetworks, networkPolicyResult, type NetworkPolicy, type NetworkPolicyResult } from '../../remote/network-policy';
import { createWorkspace, getWorkspacesSnapshot, pinSidebar, resetWorkspaces } from '../../lib/workspace-store';
import { declareSidebarMenuChord } from './keyboard/chords';
import { _resetCommandModeGestureForTesting, setCommandModeGestureSetting } from '../../lib/command-mode-gesture';
import { registerWallHandle, resetWallHandles, stubWallHandle } from './wall-handles';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** The rendered panel's frame, which its proxy's messages come from. */
const ownFrame = () => container.querySelector('iframe')?.contentWindow ?? null;

function paneProps(id: string): PaneProps {
  return { id, title: 'Raw iframe', params: { url: 'http://example.test/app' } };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  setPlatform(new FakePtyAdapter());
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  void decideEditorClose('cancel');
  resetToolDirty();
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const PROXY = 'http://127.0.0.1:61234';
type CreateIframeProxyUrl = NonNullable<PlatformAdapter['createIframeProxyUrl']>;

function proxyPlatform(result: Awaited<ReturnType<CreateIframeProxyUrl>> = { ok: true, url: `${PROXY}/app` }, swapCapable = true) {
  // A host that drives agent-browser can swap the pane to it.
  const base: PlatformAdapter = swapCapable ? installBrowserHost().platform : new FakePtyAdapter();
  // Typed as the mock, so a test can read its calls.
  const platform = Object.assign(base, { createIframeProxyUrl: vi.fn<CreateIframeProxyUrl>(async () => result) });
  setPlatform(platform);
  return platform;
}

async function renderPanel(
  actions: WallActions,
  props: PaneProps = paneProps('iframe-raw'),
  updateParameters: (patch: Record<string, unknown>) => void = () => {},
  popupEscapeEmbedUrl: string | null = null,
): Promise<HTMLIFrameElement> {
  // The panel's title/param writes go through PaneWriteContext now; forward
  // updateParams' patch to the test's mock so its assertions stay unchanged.
  const paneWrite: PaneWriteActions = { updateParams: (_id, patch) => updateParameters(patch), setTitle: () => {} };
  await act(async () => {
    root.render(
      <StrictMode>
        <PaneWriteContext.Provider value={paneWrite}>
          <WallActionsContext.Provider value={actions}>
            <PopupEscapeEmbedUrlContext.Provider value={popupEscapeEmbedUrl}>
              <IframePanel {...props} />
            </PopupEscapeEmbedUrlContext.Provider>
          </WallActionsContext.Provider>
        </PaneWriteContext.Provider>
      </StrictMode>,
    );
  });

  const iframe = container.querySelector('iframe');
  if (!iframe) throw new Error('missing iframe');
  return iframe;
}

describe('IframePanel', () => {
  // The raw fallback is the case with no proxy in front of it at all — the
  // website, Storybook, the tutorial — so it is not the trusted one. It used to
  // be framed with no sandbox and a full camera/microphone/geolocation/
  // clipboard-read grant, in a webview where the per-site prompt is often
  // absent. The sets are exact (docs/specs/security-local.md -> "Browser panes"):
  // a token added here is a privilege every framed page gets.
  it.each(['raw', 'proxied'] as const)('frames a %s page under exactly the audited sandbox and permissions', async (kind) => {
    if (kind === 'proxied') proxyPlatform();
    const iframe = await renderPanel(stubActions());
    expect(iframe.hasAttribute('data-dormouse-proxy')).toBe(kind === 'proxied');

    const tokens = (value: string | null, separator: RegExp) => (value ?? '').split(separator).map((t) => t.trim()).filter(Boolean).sort();
    expect(tokens(iframe.getAttribute('sandbox'), /\s+/)).toEqual([
      'allow-downloads', 'allow-forms', 'allow-modals', 'allow-popups', 'allow-same-origin', 'allow-scripts',
    ]);
    expect(tokens(iframe.getAttribute('allow'), /;/)).toEqual(['autoplay', 'clipboard-write', 'fullscreen']);
  });

  it('allows unsandboxed popups only for the exact embed URL supplied by the website', async () => {
    const video = 'https://video.example/embed/123';
    const props = { ...paneProps('iframe-video'), params: { url: video } };
    const allowsEscape = (frame: HTMLIFrameElement) => frame.getAttribute('sandbox')!.split(' ').includes('allow-popups-to-escape-sandbox');

    expect(allowsEscape(await renderPanel(stubActions(), props))).toBe(false);
    expect(allowsEscape(await renderPanel(stubActions(), props, undefined, video))).toBe(true);

    // Check the resolved src, including when a proxy serves a different URL
    // from the one in the pane's params.
    proxyPlatform({ ok: true, url: video });
    const port = await renderPanel(stubActions(), { ...props, params: { url: 'http://localhost:5173/' } }, undefined, video);
    expect(allowsEscape(port)).toBe(true);

    proxyPlatform({ ok: true, url: video + '/other' });
    const other = await renderPanel(stubActions(), props, undefined, video);
    expect(other.src).toBe(video + '/other');
    expect(allowsEscape(other)).toBe(false);
  });

  it('refuses an open-window url that is not http(s)', async () => {
    const onOpenBrowserPane = vi.fn();
    const platform = new FakePtyAdapter() as FakePtyAdapter & Pick<PlatformAdapter, 'createIframeProxyUrl'>;
    platform.createIframeProxyUrl = vi.fn(async () => ({ ok: true as const, url: 'http://127.0.0.1:61234/app' }));
    setPlatform(platform);
    await renderPanel(stubActions({ onOpenBrowserPane }), paneProps('iframe-openwindow'));

    // A hostile framed page picks this string; the confirm prompt is consent,
    // not a boundary, so the scheme is checked before the prompt is offered.
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { source: ownFrame(),
        origin: 'http://127.0.0.1:61234',
        data: { __dormouse: 'open-window', url: 'javascript:alert(1)' },
      }));
    });

    expect(container.textContent).not.toContain('wants to open a new tab');
    expect(onOpenBrowserPane).not.toHaveBeenCalled();
  });

  // The raw fallback puts `params.url` straight into `<iframe src>`, and the
  // sandbox keeps `allow-same-origin`, so a non-http(s) scheme there can reach
  // the embedding webview's realm. `browserSurfaceUrl` guards the control
  // socket and the `open-window` message, but the panel is the sink every
  // writer of `params.url` ends at — including the header's URL editor, whose
  // `normalizeNavUrl` passes `javascript:` and `data:` through on purpose.
  // React neutralizes `javascript:` in a `src` prop and nothing else, so
  // `data:` is the case that proves this guard does its own work.
  it.each([
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
  ])('refuses %s as a source url instead of framing it', async (url) => {
    await act(async () => {
      root.render(
        <StrictMode>
          <PaneWriteContext.Provider value={{ updateParams: () => {}, setTitle: () => {} }}>
            <WallActionsContext.Provider value={stubActions()}>
              <IframePanel id="iframe-scheme" title="Raw iframe" params={{ url }} />
            </WallActionsContext.Provider>
          </PaneWriteContext.Provider>
        </StrictMode>,
      );
    });

    expect(container.querySelector('iframe')).toBeNull();
    expect(container.textContent).toContain('frames http:// pages only');
    // `dor agent-browser open` refuses a non-http(s) target too, so it is not the remedy here.
    expect(container.textContent).not.toContain('dor agent-browser open');
    expect(container.textContent).not.toContain('Open in agent-browser');
  });

  // The panel frames the string it checked, not the one it was handed: a
  // schemeless `host:port` in `<iframe src>` would resolve against the app's
  // own origin instead of the dev server.
  it('frames the normalized url for a schemeless source', async () => {
    const iframe = await renderPanel(stubActions(), { id: 'iframe-bare', title: 'Raw iframe', params: { url: 'localhost:5173' } });

    expect(iframe.getAttribute('src')).toBe('http://localhost:5173');
  });

  it('proxies the normalized url for a schemeless source', async () => {
    const createIframeProxyUrl = vi.fn(async () => ({ ok: true as const, url: 'http://127.0.0.1:61234/app' }));
    const platform = new FakePtyAdapter() as FakePtyAdapter & Pick<PlatformAdapter, 'createIframeProxyUrl'>;
    platform.createIframeProxyUrl = createIframeProxyUrl;
    setPlatform(platform);
    await renderPanel(stubActions(), { id: 'iframe-bare-proxy', title: 'Raw iframe', params: { url: 'localhost:5173' } });

    expect(createIframeProxyUrl).toHaveBeenCalledWith('http://localhost:5173', expect.stringMatching(/^iframe-bare-proxy#/));
  });

  // docs/specs/dor-browser.md → "Iframe Proxy Leases".
  it('asks under one lease for the life of the view, and releases it on unmount', async () => {
    const createIframeProxyUrl = vi.fn(async (_url: string, _lease?: string) => ({ ok: true as const, url: 'http://127.0.0.1:61234/app' }));
    const releaseIframeProxy = vi.fn();
    const platform = new FakePtyAdapter() as FakePtyAdapter & Pick<PlatformAdapter, 'createIframeProxyUrl' | 'releaseIframeProxy'>;
    platform.createIframeProxyUrl = createIframeProxyUrl;
    platform.releaseIframeProxy = releaseIframeProxy;
    setPlatform(platform);
    await renderPanel(stubActions(), paneProps('iframe-leased'));
    await act(async () => { getAgentBrowserScreenController('iframe-leased')?.chromeActions.reload(); });
    const leases = new Set(createIframeProxyUrl.mock.calls.map(([, lease]) => lease));
    expect(createIframeProxyUrl.mock.calls.length).toBeGreaterThan(1);
    expect(leases.size).toBe(1);
    const [lease] = leases;
    act(() => root.unmount());
    expect(releaseIframeProxy).toHaveBeenLastCalledWith(lease);
    root = createRoot(container);
  });

  // StrictMode mounts, unmounts and remounts: reusing one id would send create,
  // release, create, which a transport may deliver as create, create, release
  // — closing the grant the live view was just given.
  it('never asks for a lease it has released, under StrictMode', async () => {
    const calls: string[] = [];
    const platform = new FakePtyAdapter() as FakePtyAdapter & Pick<PlatformAdapter, 'createIframeProxyUrl' | 'releaseIframeProxy'>;
    platform.createIframeProxyUrl = async (_url: string, lease?: string) => {
      calls.push(`create ${lease}`);
      return { ok: true as const, url: 'http://127.0.0.1:61234/app' };
    };
    platform.releaseIframeProxy = (lease: string) => { calls.push(`release ${lease}`); };
    setPlatform(platform);
    await renderPanel(stubActions(), paneProps('iframe-strict'));
    const released = new Set<string>();
    for (const call of calls) {
      const [verb, lease] = call.split(' ');
      if (verb === 'release') released.add(lease);
      else expect(released.has(lease), `${call} after its release in ${calls.join(', ')}`).toBe(false);
    }
    const created = calls.filter((call) => call.startsWith('create')).map((call) => call.split(' ')[1]);
    expect(created.length).toBeGreaterThan(0);
    expect(released.has(created.at(-1)!)).toBe(false);
  });

  // The frame is not the only consumer of the source URL: `liveUrl`, the
  // history entries, and the upstream base that in-frame locations are mapped
  // against all read the same string. Normalized only at the frame, a
  // schemeless `localhost:5173` parses as scheme `localhost:` with origin
  // `"null"`, so this navigation would land on `null/app` — and Back would
  // persist that into `params.url`.
  it('maps an in-frame navigation against the normalized source url', async () => {
    const platform = new FakePtyAdapter() as FakePtyAdapter & Pick<PlatformAdapter, 'createIframeProxyUrl'>;
    platform.createIframeProxyUrl = vi.fn(async () => ({ ok: true as const, url: 'http://127.0.0.1:61234/' }));
    setPlatform(platform);
    await renderPanel(stubActions(), { id: 'iframe-bare-nav', title: 'Raw iframe', params: { url: 'localhost:5173' } });

    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { source: ownFrame(),
        origin: 'http://127.0.0.1:61234',
        data: { __dormouse: 'location', url: 'http://127.0.0.1:61234/app' },
      }));
    });

    expect(getAgentBrowserScreenController('iframe-bare-nav')?.chrome().url).toBe('http://localhost:5173/app');
  });

  it('enters the raw iframe fallback on window blur focus, as focus alone and never a click', async () => {
    const onClickPanel = vi.fn();
    const onEnterPanel = vi.fn();
    const actions = stubActions({ onClickPanel, onEnterPanel });
    const iframe = await renderPanel(actions);

    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    vi.spyOn(document, 'activeElement', 'get').mockReturnValue(iframe);

    act(() => {
      window.dispatchEvent(new Event('blur'));
    });

    expect(onEnterPanel).toHaveBeenCalledWith('iframe-raw');
    // A click acknowledges the Session; DOM focus never does (docs/specs/alert.md -> Engagement).
    expect(onClickPanel).not.toHaveBeenCalled();
  });

  it('does not adopt a raw iframe blur when the app itself lost focus', async () => {
    const onEnterPanel = vi.fn();
    const actions = stubActions({ onEnterPanel });
    const iframe = await renderPanel(actions);

    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    vi.spyOn(document, 'activeElement', 'get').mockReturnValue(iframe);

    act(() => {
      window.dispatchEvent(new Event('blur'));
    });

    expect(onEnterPanel).not.toHaveBeenCalled();
  });

  // The Wall asks for focus as the pane enters passthrough, while the proxy is
  // still resolving and there is no frame to take it (issue #2098).
  describe('once its proxy resolves', () => {
    async function resolveWith(passthroughPaneId: string | null): Promise<HTMLIFrameElement> {
      let resolve!: (result: IframeProxyResult) => void;
      const platform = proxyPlatform();
      platform.createIframeProxyUrl.mockImplementation(() => new Promise((r) => { resolve = r; }));
      await act(async () => {
        root.render(
          <PassthroughPaneIdContext.Provider value={passthroughPaneId}>
            <PaneWriteContext.Provider value={{ updateParams: () => {}, setTitle: () => {} }}>
              <WallActionsContext.Provider value={stubActions()}>
                <IframePanel {...paneProps('iframe-late')} />
              </WallActionsContext.Provider>
            </PaneWriteContext.Provider>
          </PassthroughPaneIdContext.Provider>,
        );
      });
      expect(container.querySelector('iframe')).toBeNull();
      await act(async () => resolve({ ok: true, url: `${PROXY}/app` }));
      return container.querySelector('iframe')!;
    }

    it('focuses the frame of the pane in passthrough when focus was lost', async () => {
      const iframe = await resolveWith('iframe-late');
      expect(document.activeElement).toBe(iframe);
    });

    it('leaves focus that something else holds, and a pane not in passthrough', async () => {
      const field = document.body.appendChild(document.createElement('input'));
      field.focus();
      await resolveWith('iframe-late');
      expect(document.activeElement).toBe(field);
      field.remove();

      act(() => root.unmount());
      root = createRoot(container);
      await resolveWith('another-pane');
      expect(document.activeElement).toBe(document.body);
    });
  });

  it('drives iframe back and forward from the registered chrome actions', async () => {
    const updateParameters = vi.fn();
    installBrowserHost();
    await renderPanel(stubActions(), paneProps('iframe-history'), updateParameters);

    await act(async () => {
      getAgentBrowserScreenController('iframe-history')?.chromeActions.navigate('http://example.test/one');
    });
    await act(async () => {
      getAgentBrowserScreenController('iframe-history')?.chromeActions.navigate('http://example.test/two');
    });
    await act(async () => {
      getAgentBrowserScreenController('iframe-history')?.chromeActions.back();
    });
    expect(updateParameters).toHaveBeenLastCalledWith({ url: 'http://example.test/one' });

    await act(async () => {
      getAgentBrowserScreenController('iframe-history')?.chromeActions.forward();
    });
    expect(updateParameters).toHaveBeenLastCalledWith({ url: 'http://example.test/two' });
  });

  it('reloads the observed page and preserves its history', async () => {
    const platform = proxyPlatform();
    const createProxy = vi.fn<CreateIframeProxyUrl>(async (url) => ({
      ok: true as const,
      url: url.replace('http://example.test', PROXY),
    }));
    platform.createIframeProxyUrl = createProxy;
    const setTitle = vi.fn();
    function Harness() {
      const [params, setParams] = useState({ url: 'http://example.test/app' });
      return <PaneWriteContext.Provider value={{
        updateParams: (_id, patch) => setParams((current) => ({ ...current, ...patch })),
        setTitle,
      }}><WallActionsContext.Provider value={stubActions()}>
        <IframePanel id="iframe-reload-current" title="Current page" params={params} />
      </WallActionsContext.Provider></PaneWriteContext.Provider>;
    }
    await act(async () => root.render(<StrictMode><Harness /></StrictMode>));
    const chrome = () => getAgentBrowserScreenController('iframe-reload-current')!;
    const observe = async (path: string) => act(async () => {
      window.dispatchEvent(new MessageEvent('message', { source: ownFrame(),
        origin: PROXY, data: { __dormouse: 'location', url: PROXY + path, loaded: true },
      }));
    });
    // Each resolved frame first reports the document it loaded.
    await observe('/app');
    await observe('/other?q=1#part');
    const original = container.querySelector('iframe');
    setTitle.mockClear();
    await act(async () => chrome().chromeActions.reload());
    expect(createProxy).toHaveBeenLastCalledWith('http://example.test/other?q=1#part', expect.any(String));
    expect(container.querySelector('iframe')!.src).toBe(PROXY + '/other?q=1#part');
    expect(container.querySelector('iframe')).not.toBe(original);
    expect(setTitle).not.toHaveBeenCalled();
    await observe('/other?q=1#part');

    await observe('/third');
    await act(async () => chrome().chromeActions.back());
    await act(async () => chrome().chromeActions.reload());
    await act(async () => chrome().chromeActions.forward());
    expect(chrome().chrome().url).toBe('http://example.test/third');
    await act(async () => chrome().chromeActions.back());
    await act(async () => chrome().chromeActions.back());
    expect(chrome().chrome().url).toBe('http://example.test/app');
  });

  it('replaces an entry with where the server redirected it, so Back reaches the page before', async () => {
    const { platform } = installBrowserHost();
    platform.createIframeProxyUrl = vi.fn<CreateIframeProxyUrl>(async (url) => ({ ok: true as const, url: url.replace('http://example.test', PROXY) }));
    await renderPanel(stubActions(), paneProps('iframe-redirect'), vi.fn());
    const chrome = () => getAgentBrowserScreenController('iframe-redirect')!;
    const loaded = async (path: string) => act(async () => {
      window.dispatchEvent(new MessageEvent('message', { source: ownFrame(),
        origin: PROXY, data: { __dormouse: 'location', url: PROXY + path, loaded: true },
      }));
    });
    await loaded('/app');
    await act(async () => chrome().chromeActions.navigate('http://example.test/docs'));
    // The server answers /docs with a redirect to /docs/.
    await loaded('/docs/');
    expect(chrome().chrome().url).toBe('http://example.test/docs/');
    await act(async () => chrome().chromeActions.back());
    expect(chrome().chrome().url).toBe('http://example.test/app');
  });

  describe('a page moving through its own history', () => {
    const render = async (id: string) => {
      const { platform } = installBrowserHost();
      platform.createIframeProxyUrl = vi.fn<CreateIframeProxyUrl>(async (url) => ({ ok: true as const, url: url.replace('http://example.test', PROXY) }));
      await renderPanel(stubActions(), paneProps(id), vi.fn());
      const chrome = () => getAgentBrowserScreenController(id)!;
      const report = async (path: string, extra: Record<string, unknown>) => act(async () => {
        window.dispatchEvent(new MessageEvent('message', { source: ownFrame(), origin: PROXY, data: { __dormouse: 'location', url: PROXY + path, ...extra } }));
      });
      const url = () => chrome().chrome().url.replace('http://example.test', '');
      const back = async () => act(async () => chrome().chromeActions.back());
      const forward = async () => act(async () => chrome().chromeActions.forward());
      await report('/app', { loaded: true });
      return { report, url, back, forward };
    };

    it('replaces the current entry on a replaceState report', async () => {
      const { report, url, back } = await render('iframe-replace');
      await report('/a', { nav: 'push' });
      await report('/a?page=2', { nav: 'replace' });
      expect(url()).toBe('/a?page=2');
      await back();
      expect(url()).toBe('/app');
      await back();
      expect(url()).toBe('/app');
    });

    // The page's own Back to an earlier document loads it anew; its shim's
    // load report, run here as the shipped shim, says it was a traversal.
    it('moves back when the page loads an earlier entry by traversal', async () => {
      const { report, url, forward } = await render('iframe-traverse-load');
      await report('/a', { nav: 'push' });
      await act(async () => {
        runInNewContext(iframeShim('http://app.test'), {
          window: { parent: { postMessage(data: unknown, target: string) {
            if (target === PROXY) window.dispatchEvent(new MessageEvent('message', { source: ownFrame(), origin: PROXY, data }));
          } } },
          location: { origin: PROXY, href: `${PROXY}/app` },
          document: { readyState: 'complete', documentElement: null, body: null, hasFocus: () => false },
          history: {},
          performance: { getEntriesByType: () => [{ type: 'back_forward' }] },
          addEventListener: () => {},
          setTimeout: (run: () => void) => { run(); return 0; },
          URL,
        });
      });
      expect(url()).toBe('/app');
      await forward();
      expect(url()).toBe('/a');
    });

    it('moves to the entry a popstate names and keeps Forward', async () => {
      const { report, url, back, forward } = await render('iframe-traverse');
      await report('/a', { nav: 'push' });
      await report('/b', { nav: 'push' });
      await report('/a', { nav: 'traverse' });
      expect(url()).toBe('/a');
      await forward();
      expect(url()).toBe('/b');
      await back();
      await back();
      expect(url()).toBe('/app');
    });

    // A hundred renders: past the default 5 s on a loaded machine.
    it('keeps the latest 50 entries', async () => {
      const { report, url, back } = await render('iframe-cap');
      for (let i = 1; i <= 50; i++) await report(`/p${i}`, { nav: 'push' });
      for (let i = 0; i < 50; i++) await back();
      expect(url()).toBe('/p1');
    }, 20_000);
  });

  it('reloads a raw frame even when its URL is unchanged', async () => {
    const original = await renderPanel(stubActions(), paneProps('iframe-raw-reload'));
    await act(async () => getAgentBrowserScreenController('iframe-raw-reload')!.chromeActions.reload());
    expect(container.querySelector('iframe')!.src).toBe(original.src);
    expect(container.querySelector('iframe')).not.toBe(original);
  });

  it('maps proxied frame location messages into chrome without updating params', async () => {
    const updateParameters = vi.fn();
    const { platform } = installBrowserHost();
    platform.createIframeProxyUrl = vi.fn(async () => ({
      ok: true as const,
      url: 'http://127.0.0.1:61234/app',
    }));
    await renderPanel(stubActions(), paneProps('iframe-proxied'), updateParameters);

    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { source: ownFrame(),
        origin: 'http://127.0.0.1:61234',
        data: { __dormouse: 'location', url: 'http://127.0.0.1:61234/other/?q=1#frag' },
      }));
    });

    expect(updateParameters).not.toHaveBeenCalled();
    expect(getAgentBrowserScreenController('iframe-proxied')?.chrome().url).toBe('http://example.test/other/?q=1#frag');
  });

  it('shows the page it framed while the frame is where the proxy put it, at whatever path', async () => {
    const { platform } = installBrowserHost();
    platform.createIframeProxyUrl = vi.fn(async () => ({ ok: true as const, url: 'http://127.0.0.1:61234/served/token/view' }));
    await renderPanel(stubActions(), paneProps('iframe-repathed'));
    const report = (url: string) => act(async () => {
      window.dispatchEvent(new MessageEvent('message', { source: ownFrame(), origin: 'http://127.0.0.1:61234', data: { __dormouse: 'location', url, loaded: true } }));
    });
    const chrome = () => getAgentBrowserScreenController('iframe-repathed')?.chrome().url;

    await report('http://127.0.0.1:61234/served/token/view');
    expect(chrome()).toBe('http://example.test/app');
    await report('http://127.0.0.1:61234/other');
    expect(chrome()).toBe('http://example.test/other');
  });

  // Any page can post to this window: another pane's proxy, an upstream that
  // escaped one, the webview itself. Only this panel's own proxy origin speaks
  // for its frame (docs/specs/security-local.md -> "Browser panes").
  it('acts on no message from any origin but its own proxy', async () => {
    const onClickPanel = vi.fn();
    const onFrameLeader = vi.fn();
    proxyPlatform({ ok: true, url: `${PROXY}/app` });
    const frame = await renderPanel(stubActions({ onClickPanel, onFrameLeader }), paneProps('iframe-foreign'));
    frame.focus();
    const chrome = () => getAgentBrowserScreenController('iframe-foreign')?.chrome().url;
    const before = chrome();
    const send = (origin: string, data: unknown) => act(async () => {
      window.dispatchEvent(new MessageEvent('message', { origin, source: frame.contentWindow, data }));
    });

    for (const origin of ['http://127.0.0.1:61235', 'http://localhost:61234', 'https://evil.example', window.location.origin, 'null']) {
      await send(origin, { __dormouse: 'pointerdown' });
      await send(origin, { __dormouse: 'leader' });
      await send(origin, { __dormouse: 'location', url: `${PROXY}/other`, loaded: true });
      await send(origin, { __dormouse: 'open-window', url: `${PROXY}/docs` });
      await send(origin, { __dormouse: 'navigate', url: 'http://localhost:5173/elsewhere' });
    }
    expect(onClickPanel).not.toHaveBeenCalled();
    expect(onFrameLeader).not.toHaveBeenCalled();
    expect(chrome()).toBe(before);
    expect(container.textContent).not.toContain('Open in new pane');

    await send(PROXY, { __dormouse: 'pointerdown' });
    expect(onClickPanel).toHaveBeenCalledWith('iframe-foreign');
  });

  it.each([
    ['pointerdown', 'onClickPanel'],
    ['leader', 'onFrameLeader'],
  ] as const)('takes %s only from its own frame, while that frame holds focus', async (kind, action) => {
    const acted = vi.fn();
    proxyPlatform({ ok: true, url: `${PROXY}/app` });
    const frame = await renderPanel(stubActions({ [action]: acted }), paneProps('iframe-focus'));
    const other = document.createElement('iframe');
    document.body.appendChild(other);
    const send = (source: Window | null) => act(async () => {
      window.dispatchEvent(new MessageEvent('message', { origin: PROXY, source, data: { __dormouse: kind } }));
    });

    await send(frame.contentWindow); // Nothing holds focus.
    other.focus();
    await send(frame.contentWindow); // Another frame holds it.
    await send(other.contentWindow); // That frame, on this panel's origin.
    frame.focus();
    await send(other.contentWindow); // This frame holds it, but another sent.
    await send(null);
    other.remove();
    expect(acted).not.toHaveBeenCalled();

    await send(frame.contentWindow);
    expect(acted).toHaveBeenCalledOnce();
  });

  it("keeps its shim on the app's command-mode gesture", async () => {
    proxyPlatform({ ok: true, url: `${PROXY}/app` });
    const frame = await renderPanel(stubActions(), paneProps('iframe-gesture'));
    const told = vi.spyOn(frame.contentWindow!, 'postMessage');
    const custom = { first: 'ShiftLeft', second: 'ShiftRight' } as const;
    try {
      setCommandModeGestureSetting({ useDefault: false, custom });
      expect(told).toHaveBeenCalledWith({ __dormouse: 'leader-gesture', gesture: custom }, PROXY);
    } finally {
      _resetCommandModeGestureForTesting();
    }
  });

  it('toggles a pinned sidebar on sidebar-toggle only from its own frame while it holds focus, and ignores it with none pinned', async () => {
    declareSidebarMenuChord();
    resetWorkspaces();
    const sidebar = getWorkspacesSnapshot().workspaces[0].id;
    createWorkspace({ id: 'workspace:2', name: 'docs', activate: false });
    const showNotice = vi.fn();
    registerWallHandle(stubWallHandle(sidebar, { showNotice }));
    proxyPlatform({ ok: true, url: `${PROXY}/app` });
    const frame = await renderPanel(stubActions(), paneProps('iframe-sidebar'));
    const send = (source: Window | null) => act(async () => {
      window.dispatchEvent(new MessageEvent('message', { origin: PROXY, source, data: { __dormouse: 'sidebar-toggle' } }));
    });
    try {
      frame.focus();
      await send(frame.contentWindow);
      expect(showNotice).not.toHaveBeenCalled();
      // The frame's shim learns the chord it now claims.
      const told = vi.spyOn(frame.contentWindow!, 'postMessage');
      pinSidebar(sidebar);
      expect(told).toHaveBeenCalledWith({ __dormouse: 'sidebar-chord', modifier: expect.stringMatching(/^(meta|ctrl)$/) }, PROXY);
      const other = document.createElement('iframe');
      document.body.appendChild(other);
      other.focus();
      await send(frame.contentWindow); // Another frame holds focus.
      frame.focus();
      await send(other.contentWindow); // This frame holds it, but another sent.
      other.remove();
      expect(getWorkspacesSnapshot().sidebar?.collapsed).toBe(false);
      await send(frame.contentWindow);
      expect(getWorkspacesSnapshot().sidebar?.collapsed).toBe(true);
    } finally {
      resetWallHandles();
      resetWorkspaces();
    }
  });

  it('re-resolves the proxy on Back after an observed in-frame navigation', async () => {
    const updateParameters = vi.fn();
    const { platform } = installBrowserHost();
    // Fixed URL so the proxy origin stays stable (the message handler gates on
    // it); re-resolution is observed via the call count, not a changed src.
    const createProxy = vi.fn(async () => ({ ok: true as const, url: 'http://127.0.0.1:61234/app' }));
    platform.createIframeProxyUrl = createProxy;
    await renderPanel(stubActions(), paneProps('iframe-back'), updateParameters);

    // Observe an in-frame navigation: it adds a history entry but, by design,
    // does not write params.url back, so params.url stays the source URL.
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { source: ownFrame(),
        origin: 'http://127.0.0.1:61234',
        data: { __dormouse: 'location', url: 'http://127.0.0.1:61234/other' },
      }));
    });

    const callsBeforeBack = createProxy.mock.calls.length;
    await act(async () => {
      getAgentBrowserScreenController('iframe-back')?.chromeActions.back();
    });

    // Back targets the original (still-persisted) URL, so updateParameters is a
    // no-op write — the proxy must still re-resolve or the frame would keep
    // showing /other while the chrome shows /app.
    expect(updateParameters).toHaveBeenLastCalledWith({ url: 'http://example.test/app' });
    expect(createProxy.mock.calls.length).toBeGreaterThan(callsBeforeBack);
  });

  it('re-resolves the proxy on a URL-bar navigation to the persisted URL after an in-frame navigation', async () => {
    const { platform } = installBrowserHost();
    const createProxy = vi.fn(async () => ({ ok: true as const, url: 'http://127.0.0.1:61234/app' }));
    platform.createIframeProxyUrl = createProxy;
    await renderPanel(stubActions(), paneProps('iframe-nav'), vi.fn());
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { source: ownFrame(),
        origin: 'http://127.0.0.1:61234',
        data: { __dormouse: 'location', url: 'http://127.0.0.1:61234/other' },
      }));
    });
    const callsBefore = createProxy.mock.calls.length;
    await act(async () => {
      getAgentBrowserScreenController('iframe-nav')?.chromeActions.navigate('http://example.test/app');
    });
    expect(createProxy.mock.calls.length).toBeGreaterThan(callsBefore);
  });
});

describe('before its first paint', () => {
  const hidden = (iframe: HTMLIFrameElement) => iframe.classList.contains('opacity-0');
  function renderUrl(url: string, onReady?: () => void) {
    act(() => {
      root.render(
        <PaneWriteContext.Provider value={{ updateParams: () => {}, setTitle: () => {} }}>
          <WallActionsContext.Provider value={stubActions()}>
            <IframePanel id="iframe-paint" title="t" params={{ url }} onReady={onReady} />
          </WallActionsContext.Provider>
        </PaneWriteContext.Provider>,
      );
    });
    return container.querySelector('iframe')!;
  }

  it('hides the frame until its first load, then reports ready a frame later', () => {
    vi.useFakeTimers();
    try {
      const onReady = vi.fn();
      const iframe = renderUrl('http://example.test/a', onReady);
      expect(hidden(iframe)).toBe(true);
      act(() => { iframe.dispatchEvent(new Event('load')); });
      expect(hidden(iframe)).toBe(false);
      expect(onReady).not.toHaveBeenCalled();
      act(() => { vi.advanceTimersToNextFrame(); });
      expect(onReady).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never hides a loaded frame again when it navigates', async () => {
    const iframe = renderUrl('http://example.test/a');
    await act(async () => { iframe.dispatchEvent(new Event('load')); });
    const next = renderUrl('http://example.test/b');
    expect(next.getAttribute('src')).toBe('http://example.test/b');
    expect(hidden(next)).toBe(false);
  });

  it('waits for a Tool\'s first page to wear the theme as well as load', async () => {
    vi.useFakeTimers();
    try {
      proxyPlatform();
      const onReady = vi.fn();
      await act(async () => {
        root.render(
          <PaneWriteContext.Provider value={{ updateParams: () => {}, setTitle: () => {} }}>
            <WallActionsContext.Provider value={stubActions()}>
              <IframePanel id="iframe-tool-paint" title="t" params={{ url: 'http://localhost:4173/', surfaceType: 'tool' }} onReady={onReady} />
            </WallActionsContext.Provider>
          </PaneWriteContext.Provider>,
        );
      });
      const iframe = container.querySelector('iframe')!;
      act(() => { iframe.dispatchEvent(new Event('load')); });
      expect(hidden(iframe)).toBe(true);
      act(() => {
        window.dispatchEvent(new MessageEvent('message', { origin: PROXY, source: iframe.contentWindow, data: { __dormouse: 'themed' } }));
      });
      expect(hidden(iframe)).toBe(false);
      act(() => { vi.advanceTimersToNextFrame(); });
      expect(onReady).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a frame whose load never fires after a second', async () => {
    vi.useFakeTimers();
    try {
      const iframe = renderUrl('http://example.test/a');
      await act(async () => { vi.advanceTimersByTime(900); });
      expect(hidden(iframe)).toBe(true);
      await act(async () => { vi.advanceTimersByTime(200); });
      expect(hidden(iframe)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('iframe failures offer a way out', () => {
  // The shim's load report (`pageshow` / `DOMContentLoaded`); a clicked link's
  // report carries no `loaded`.
  const report = async (path = '/app', loaded = true) => {
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { source: ownFrame(),
        origin: PROXY,
        data: { __dormouse: 'location', url: `${PROXY}${path}`, ...(loaded ? { loaded: true } : {}) },
      }));
    });
  };
  const button = (label: string) => Array.from(container.querySelectorAll('button')).find((b) => b.textContent === label);
  const banner = () => container.querySelector('[role="status"]');

  it('flags a proxied document the shim never reported from, and clears it when one reports', async () => {
    vi.useFakeTimers();
    try {
      const onSwapRenderMode = vi.fn();
      const platform = proxyPlatform();
      const iframe = await renderPanel(stubActions({ onSwapRenderMode }), paneProps('iframe-uninstrumented'));

      // An instrumented document reports its location, so its load is fine.
      await report();
      await act(async () => { iframe.dispatchEvent(new Event('load')); });
      await act(async () => { vi.advanceTimersByTime(1100); });
      expect(banner()).toBeNull();

      // It navigates off the proxy: a load with no report.
      await act(async () => { vi.advanceTimersByTime(2000); });
      await act(async () => { iframe.dispatchEvent(new Event('load')); });
      await act(async () => { vi.advanceTimersByTime(1100); });
      expect(banner()?.textContent).toContain('Dormouse can’t follow this page');

      await act(async () => { button('Open in agent-browser')!.click(); });
      expect(onSwapRenderMode).toHaveBeenCalledWith('iframe-uninstrumented', 'agent-browser-screencast', { mode: 'pane-sync' });

      const resolved = vi.mocked(platform.createIframeProxyUrl).mock.calls.length;
      await act(async () => { button('Reload')!.click(); });
      expect(vi.mocked(platform.createIframeProxyUrl).mock.calls.length).toBeGreaterThan(resolved);
      expect(banner()).toBeNull();

      // Reload replaced the frame. Flag its new document, then clear on a report.
      await report();
      await act(async () => { vi.advanceTimersByTime(2000); });
      await act(async () => { container.querySelector('iframe')!.dispatchEvent(new Event('load')); });
      await act(async () => { vi.advanceTimersByTime(1100); });
      expect(banner()).not.toBeNull();
      await report('/back-on-the-proxy');
      expect(banner()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // The real shim in the frame's document, reached as the browser would: what the
  // panel posts the frame arrives from its parent at the app's origin, and what
  // the shim posts arrives at the panel from the proxy. Its document reports its
  // load at once; `leave` replaces it with a document that carries no shim.
  const APP = 'http://app.test';
  const shimInFrame = async (iframe: HTMLIFrameElement) => {
    const listeners: Array<(event: Record<string, unknown>) => void> = [];
    const parent = { postMessage(data: unknown, target: string) {
      if (target === APP) window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow, origin: PROXY, data }));
    } };
    let here = true;
    vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(((data: unknown, target: string) => {
      if (here && target === PROXY) for (const listener of listeners) listener({ source: parent, origin: APP, data });
    }) as typeof window.postMessage);
    await act(async () => {
      runInNewContext(iframeShim(APP), {
        window: { parent },
        frames: [],
        location: { origin: PROXY, href: `${PROXY}/app` },
        document: { readyState: 'complete', documentElement: null, body: null, hasFocus: () => false },
        history: {},
        addEventListener: (type: string, listener: (event: Record<string, unknown>) => void) => { if (type === 'message') listeners.push(listener); },
        setTimeout: (run: () => void) => { run(); return 0; },
        URL,
      });
    });
    return { leave: () => { here = false; } };
  };

  // WebKit fires the frame's load for a fragment navigation (a hash link, or
  // `location.hash =`), though the document stays and so sends no load report.
  it('keeps following a document that is still there after a load', async () => {
    vi.useFakeTimers();
    try {
      proxyPlatform();
      const iframe = await renderPanel(stubActions(), paneProps('iframe-fragment-load'));
      await shimInFrame(iframe);
      await act(async () => { vi.advanceTimersByTime(2000); });
      await report('/app#/delta/123', false);
      await act(async () => { iframe.dispatchEvent(new Event('load')); });
      await act(async () => { vi.advanceTimersByTime(1100); });
      expect(banner()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('flags a load whose document no longer answers', async () => {
    vi.useFakeTimers();
    try {
      proxyPlatform();
      const iframe = await renderPanel(stubActions(), paneProps('iframe-left-shim'));
      const shim = await shimInFrame(iframe);
      await act(async () => { vi.advanceTimersByTime(2000); });
      shim.leave();
      await act(async () => { iframe.dispatchEvent(new Event('load')); });
      await act(async () => { vi.advanceTimersByTime(1100); });
      expect(banner()?.textContent).toContain('Dormouse can’t follow this page');
    } finally {
      vi.useRealTimers();
    }
  });

  // The proxy instruments HTML only: an image, PDF or JSON document framed from
  // the start carries no shim and is working, not lost.
  it('judges nothing until the frame\'s shim has reported once', async () => {
    vi.useFakeTimers();
    try {
      proxyPlatform();
      const iframe = await renderPanel(stubActions(), paneProps('iframe-non-html'));
      await act(async () => { iframe.dispatchEvent(new Event('load')); });
      await act(async () => { vi.advanceTimersByTime(1100); });
      expect(banner()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not count a clicked link\'s report as the next document reporting', async () => {
    vi.useFakeTimers();
    try {
      proxyPlatform();
      const iframe = await renderPanel(stubActions(), paneProps('iframe-click-report'));
      await report();
      await act(async () => { vi.advanceTimersByTime(2000); });
      // A same-origin link to a proxied PDF: the page being left reports the
      // href a tick after the click, and the shim-less PDF loads right after.
      await report('/manual.pdf', false);
      await act(async () => { vi.advanceTimersByTime(50); });
      await act(async () => { iframe.dispatchEvent(new Event('load')); });
      await act(async () => { vi.advanceTimersByTime(1100); });
      expect(banner()).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not count a clicked link that leaves the proxy as the shim reporting', async () => {
    vi.useFakeTimers();
    try {
      proxyPlatform();
      const iframe = await renderPanel(stubActions(), paneProps('iframe-offproxy-link'));
      await report();
      await act(async () => { vi.advanceTimersByTime(2000); });
      // The shim posts a clicked link's href just before the frame navigates.
      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', { source: ownFrame(), origin: PROXY, data: { __dormouse: 'location', url: 'https://elsewhere.example/' } }));
      });
      await act(async () => { iframe.dispatchEvent(new Event('load')); });
      await act(async () => { vi.advanceTimersByTime(1100); });
      expect(banner()).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers agent-browser on an unproxyable url, with the command as the fallback', async () => {
    const onSwapRenderMode = vi.fn();
    proxyPlatform({ ok: false, reason: 'scheme', detail: 'the embedded view frames http:// pages only' });
    await act(async () => {
      root.render(
        <PaneWriteContext.Provider value={{ updateParams: () => {}, setTitle: () => {} }}>
          <WallActionsContext.Provider value={stubActions({ onSwapRenderMode })}>
            <IframePanel id="iframe-https" title="t" params={{ url: 'https://example.com/' }} />
          </WallActionsContext.Provider>
        </PaneWriteContext.Provider>,
      );
    });

    expect(container.textContent).toContain('Can’t frame this URL — the embedded view frames http:// pages only.');
    expect(container.textContent).toContain('dor agent-browser open https://example.com/');
    await act(async () => { button('Open in agent-browser')!.click(); });
    expect(onSwapRenderMode).toHaveBeenCalledWith('iframe-https', 'agent-browser-screencast', { mode: 'pane-sync' });

    // The remembered provider is the one offered.
    rememberBrowserProvider('playwright');
    try {
      await act(async () => { root.render(<></>); });
      await act(async () => {
        root.render(
          <PaneWriteContext.Provider value={{ updateParams: () => {}, setTitle: () => {} }}>
            <WallActionsContext.Provider value={stubActions({ onSwapRenderMode })}>
              <IframePanel id="iframe-https-pw" title="t" params={{ url: 'https://example.com/' }} />
            </WallActionsContext.Provider>
          </PaneWriteContext.Provider>,
        );
      });
      expect(container.textContent).toContain('dor playwright open https://example.com/');
      await act(async () => { button('Open in playwright')!.click(); });
      expect(onSwapRenderMode).toHaveBeenLastCalledWith('iframe-https-pw', 'playwright-screencast', { mode: 'pane-sync' });
    } finally {
      rememberBrowserProvider('agent-browser');
    }

    // A host that cannot launch one keeps only the command.
    proxyPlatform({ ok: false, reason: 'scheme' }, false);
    await act(async () => { root.render(<></>); });
    await act(async () => {
      root.render(
        <PaneWriteContext.Provider value={{ updateParams: () => {}, setTitle: () => {} }}>
          <WallActionsContext.Provider value={stubActions()}>
            <IframePanel id="iframe-https-2" title="t" params={{ url: 'https://example.com/' }} />
          </WallActionsContext.Provider>
        </PaneWriteContext.Provider>,
      );
    });
    expect(button('Open in agent-browser')).toBeUndefined();
    expect(container.textContent).toContain('dor agent-browser open https://example.com/');
  });

  it('offers the webview, and names dor webview, on an unproxyable url where the host has pane webviews', async () => {
    const onSwapRenderMode = vi.fn();
    installPaneWebview(proxyPlatform({ ok: false, reason: 'scheme', detail: 'the embedded view frames http:// pages only' }));
    await act(async () => {
      root.render(
        <PaneWriteContext.Provider value={{ updateParams: () => {}, setTitle: () => {} }}>
          <WallActionsContext.Provider value={stubActions({ onSwapRenderMode })}>
            <IframePanel id="iframe-https" title="t" params={{ url: 'https://example.com/' }} />
          </WallActionsContext.Provider>
        </PaneWriteContext.Provider>,
      );
    });
    expect(container.textContent).toContain('or run dor webview https://example.com/');
    expect(button('Open in agent-browser')).toBeUndefined();
    await act(async () => { button('Open in webview')!.click(); });
    expect(onSwapRenderMode).toHaveBeenCalledExactlyOnceWith('iframe-https', 'webview');
  });

  // A page can raise it, so only Esc answers it, and it takes the keyboard from
  // the frame of the pane the user is in rather than leave a grant under Enter.
  it('takes the keyboard for a new-tab prompt in the pane the user is in, answering Esc alone', async () => {
    proxyPlatform();
    const onOpenBrowserPane = vi.fn();
    await act(async () => {
      root.render(
        <PassthroughPaneIdContext.Provider value="iframe-raw">
          <PaneWriteContext.Provider value={{ updateParams: () => {}, setTitle: () => {} }}>
            <WallActionsContext.Provider value={stubActions({ onOpenBrowserPane })}>
              <IframePanel {...paneProps('iframe-raw')} />
            </WallActionsContext.Provider>
          </PaneWriteContext.Provider>
        </PassthroughPaneIdContext.Provider>,
      );
    });
    const iframe = container.querySelector('iframe')!;
    expect(document.activeElement).toBe(iframe);
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { source: ownFrame(), origin: PROXY, data: { __dormouse: 'open-window', url: `${PROXY}/docs` } }));
    });
    const prompt = container.querySelector<HTMLElement>('[data-pane-dialog]')!;
    expect(document.activeElement).toBe(prompt);
    // The Wall entering the pane focuses the prompt, not the frame under it.
    act(() => iframe.focus());
    act(() => focusSession('iframe-raw', true));
    expect(document.activeElement).toBe(prompt);
    const press = (key: string) => act(() => prompt.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
    for (const key of ['Enter', ' ', '1']) press(key);
    expect(onOpenBrowserPane).not.toHaveBeenCalled();
    press('Escape');
    expect(container.querySelector('[data-pane-dialog]')).toBeNull();
    expect(onOpenBrowserPane).not.toHaveBeenCalled();
  });

  it('holds a new-tab prompt back while its pane is out of sight', async () => {
    proxyPlatform();
    const props = paneProps('iframe-parked');
    await renderPanel(stubActions(), { ...props, parked: true });
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { source: ownFrame(), origin: PROXY, data: { __dormouse: 'open-window', url: `${PROXY}/docs` } }));
    });
    expect(button('Open in new pane')).toBeUndefined();
    await renderPanel(stubActions(), props);
    expect(button('Open in new pane')).toBeDefined();
  });

  it('opens a new tab without asking only with a click behind it, from its own frame while that frame holds focus, once per click', async () => {
    const onOpenBrowserPane = vi.fn();
    proxyPlatform();
    const frame = await renderPanel(stubActions({ onOpenBrowserPane }), paneProps('iframe-activated'));
    const other = document.createElement('iframe');
    document.body.appendChild(other);
    const activation = { isActive: true };
    const openWindow = (path: string, source = frame.contentWindow) => act(async () => {
      window.dispatchEvent(new MessageEvent('message', { origin: PROXY, source, data: { __dormouse: 'open-window', url: `${PROXY}${path}` } }));
    });
    const asked = async () => {
      expect(onOpenBrowserPane).not.toHaveBeenCalled();
      await act(async () => { button('Cancel')!.click(); });
    };
    try {
      // No activation API: the user confirms.
      frame.focus();
      await openWindow('/unsupported');
      await asked();
      Object.defineProperty(navigator, 'userActivation', { configurable: true, value: activation });
      // A click elsewhere in the app while the frame does not hold focus.
      other.focus();
      await openWindow('/unfocused');
      await asked();
      // Focused, with no click behind it.
      frame.focus();
      activation.isActive = false;
      await openWindow('/unactivated');
      await asked();
      // Another frame posting while this one holds focus: its own pane's to answer.
      activation.isActive = true;
      await openWindow('/other', other.contentWindow);
      expect(onOpenBrowserPane).not.toHaveBeenCalled();
      expect(button('Cancel')).toBeUndefined();

      await openWindow('/docs');
      expect(onOpenBrowserPane).toHaveBeenCalledExactlyOnceWith('iframe-activated', 'http://example.test/docs');
      expect(button('Open in new pane')).toBeUndefined();
      // Only the first open under one activation skips the confirm.
      onOpenBrowserPane.mockClear();
      await openWindow('/again');
      await asked();
      // Once the activation lapses, with no request meanwhile, the next
      // click's first open skips it again.
      activation.isActive = false;
      await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
      activation.isActive = true;
      await openWindow('/next');
      expect(onOpenBrowserPane).toHaveBeenCalledExactlyOnceWith('iframe-activated', 'http://example.test/next');
    } finally {
      delete (navigator as { userActivation?: unknown }).userActivation;
      other.remove();
    }
  });

  it('opens a new https:// tab in agent-browser instead of an iframe that would refuse it', async () => {
    const onOpenBrowserPane = vi.fn();
    proxyPlatform();
    await renderPanel(stubActions({ onOpenBrowserPane }), paneProps('iframe-newtab'));
    const openWindow = async (url: string) => {
      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', { source: ownFrame(), origin: PROXY, data: { __dormouse: 'open-window', url } }));
      });
    };

    await openWindow('https://accounts.example/login');
    expect(button('Open in new pane')).toBeUndefined();
    await act(async () => { button('Open in agent-browser')!.click(); });
    expect(onOpenBrowserPane).toHaveBeenLastCalledWith('iframe-newtab', 'https://accounts.example/login');

    await openWindow(`${PROXY}/docs`);
    await act(async () => { button('Open in new pane')!.click(); });
    expect(onOpenBrowserPane).toHaveBeenLastCalledWith('iframe-newtab', 'http://example.test/docs');

    // Where the host has pane webviews, the Wall opens it in one.
    installPaneWebview(getPlatform());
    await openWindow('https://accounts.example/login');
    expect(button('Open in agent-browser')).toBeUndefined();
    expect(container.textContent).toContain('It is an https:// page, and the embedded view frames http:// pages only.');
    await act(async () => { button('Open in webview')!.click(); });
    expect(onOpenBrowserPane).toHaveBeenLastCalledWith('iframe-newtab', 'https://accounts.example/login');
    // An http:// page too, which may land as a tab in an open webview pane.
    await openWindow(`${PROXY}/docs`);
    expect(button('Open in new pane')).toBeUndefined();
    await act(async () => { button('Open in webview')!.click(); });
    expect(onOpenBrowserPane).toHaveBeenLastCalledWith('iframe-newtab', 'http://example.test/docs');
  });
});

describe('the render modes a tool is offered (regression: PR #493 review)', () => {
  // A tool's `render` is `iframe` or `agent-browser-screencast`, so pop-out has no
  // renderer to land in: offering it tears the browser down and re-derives the
  // same screencast, so the user asks for a native window and gets a reload;
  // and a Playwright mode would be written as its render and launch nothing.
  // `FakePtyAdapter` launches no browser, so every mode would be absent off the
  // stock fake — make the host capable first, or the assertion is vacuous.
  function withCapableHost() {
    installBrowserHost();
  }

  it('offers every mode on a plain browser surface', async () => {
    withCapableHost();
    await renderPanel(stubActions({}), {
      id: 'iframe-plain',
      title: 'Plain',
      params: { surfaceType: 'browser', url: 'http://example.test/app' },
    });
    expect(getAgentBrowserScreenController('iframe-plain')?.renderModes)
      .toEqual(['agent-browser-screencast', 'agent-browser-popout', 'playwright-screencast', 'playwright-popout', 'iframe']);
  });

  it('offers a tool only its declarable renders, and swaps to nothing else', async () => {
    withCapableHost();
    const onSwapRenderMode = vi.fn();
    await renderPanel(stubActions({ onSwapRenderMode }), {
      id: 'iframe-tool',
      title: 'storybook',
      params: { surfaceType: 'tool', url: 'http://localhost:6006/' },
    });
    const controller = getAgentBrowserScreenController('iframe-tool')!;
    expect(controller.renderModes).toEqual(['agent-browser-screencast', 'playwright-screencast', 'iframe']);
    await act(async () => {
      controller.actions.setRenderMode?.('agent-browser-popout');
      controller.actions.setRenderMode?.('agent-browser-screencast');
    });
    expect(onSwapRenderMode).toHaveBeenCalledExactlyOnceWith('iframe-tool', 'agent-browser-screencast');
  });
});

describe('external origins', () => {
  const TAILNET_PAGE = 'http://100.101.1.2:5173';
  const TAILNET = '100.64.0.0/10';
  const EXTERNAL = 'http://docs.example';
  const button = (label: string) => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);

  /**
   * A Burrow service holding the network policy, which tells every subscriber
   * of each change, and a host whose proxy gate reads it: `localhost` is this
   * machine, the tailnet page is on Tailscale, `192.168.50.7` on a private
   * network this machine is not on, and anything else public.
   */
  function policyHost(platform: PlatformAdapter, initial: NetworkPolicy) {
    let network: NetworkPolicyResult = networkPolicyResult(initial, 'hosted', []);
    const listeners = new Set<(data: unknown) => void>();
    const emit = (policy: NetworkPolicy) => {
      network = networkPolicyResult(policy, 'hosted', []);
      for (const listener of listeners) listener({ name: 'network-policy', ...network });
    };
    const command = vi.fn(async (cmd: string, params?: unknown) => {
      if (cmd === 'networkPolicy') return network;
      if (cmd === 'setNetworkPolicy') {
        emit((params as { policy: NetworkPolicy }).policy);
        return network;
      }
      return null;
    });
    platform.burrow = {
      command, respond: () => {}, notify: () => {},
      on: (name: string, listener: (data: unknown) => void) => {
        if (name !== 'network-policy') return () => {};
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    } as unknown as BurrowLink;
    const createProxy = vi.fn(async (target: string) => {
      const { hostname, pathname } = new URL(target);
      const framed = { ok: true as const, url: `${PROXY}${pathname}` };
      if (hostname === 'localhost') return framed;
      if (hostname === '100.101.1.2') {
        return activeAllowedNetworks(network.policy).includes(TAILNET) ? framed
          : { ok: false as const, reason: 'external' as const, offer: { label: 'Tailscale', prefixes: [TAILNET] } };
      }
      if (hostname === '192.168.50.7') return { ok: false as const, reason: 'external' as const };
      return { ok: false as const, reason: 'external' as const, publicAddress: true };
    });
    platform.createIframeProxyUrl = createProxy;
    return { command, createProxy, emit };
  }

  /** A pane under {@link policyHost}, whose param writes land back in its props. */
  async function renderGated(url: string, actions: WallActions = stubActions(), policy: NetworkPolicy = { level: 'nothing', allowed: ['10.8.0.0/24'], autoUpdate: false }, webviews = false) {
    const platform = installBrowserHost().platform;
    if (webviews) installPaneWebview(platform);
    const host = policyHost(platform, policy);
    const openExternal = vi.fn();
    platform.openExternal = openExternal;
    const writes: Record<string, unknown>[] = [];
    function Pane() {
      const [params, setParams] = useState<Record<string, unknown>>({ url });
      const paneWrite: PaneWriteActions = {
        updateParams: (_id, patch) => { writes.push(patch); setParams((prev) => ({ ...prev, ...patch })); },
        setTitle: () => {},
      };
      return (
        <PaneWriteContext.Provider value={paneWrite}>
          <WallActionsContext.Provider value={actions}>
            <IframePanel id="iframe-external" title="t" params={params} />
          </WallActionsContext.Provider>
        </PaneWriteContext.Provider>
      );
    }
    await act(async () => { root.render(<Pane />); });
    await act(async () => {});
    return { ...host, openExternal, writes };
  }

  it('warns before framing a page on a network not allowed, then frames it once Allow adds that network', async () => {
    const { command, createProxy } = await renderGated(`${TAILNET_PAGE}/guide`, stubActions(), {
      level: 'local', allowed: ['10.8.0.0/24'], autoUpdate: false,
    });
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.textContent).toContain('Page on another device');
    expect(container.textContent).toContain(TAILNET_PAGE);
    expect(container.textContent).toContain('Pages on an allowed network can reach this computer’s services');
    expect(createProxy).toHaveBeenLastCalledWith(`${TAILNET_PAGE}/guide`, expect.any(String));

    await act(async () => { button(`Allow Tailscale (${TAILNET})`)!.click(); });
    await act(async () => {});
    // Added to what the service last answered, its level left alone.
    expect(command).toHaveBeenCalledWith('setNetworkPolicy', {
      policy: { level: 'local', allowed: ['10.8.0.0/24', TAILNET], autoUpdate: false },
    });
    expect(container.querySelector('iframe')?.getAttribute('src')).toBe(`${PROXY}/guide`);
  });

  it('with networking off, offers to turn it on with the network, and closes the preview when it goes off again', async () => {
    const { command, emit } = await renderGated(`${TAILNET_PAGE}/guide`, stubActions(), {
      level: 'nothing', allowed: [TAILNET], autoUpdate: false,
    });
    // The network is on the list, but previews read none while networking is off.
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.textContent).toContain('and networking is off');
    expect(button(`Allow Tailscale (${TAILNET})`)).toBeFalsy();

    await act(async () => { button(`Enable networking and allow Tailscale (${TAILNET})`)!.click(); });
    await act(async () => {});
    expect(command).toHaveBeenCalledWith('setNetworkPolicy', {
      policy: { level: 'anywhere', allowed: [TAILNET], autoUpdate: false },
    });
    expect(container.querySelector('iframe')?.getAttribute('src')).toBe(`${PROXY}/guide`);

    await act(async () => { emit({ level: 'nothing', allowed: [TAILNET], autoUpdate: false }); });
    await act(async () => {});
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.textContent).toContain('Page on another device');
  });

  it('turns networking on at the level it was turned off from, so phones stay restricted', async () => {
    const { command } = await renderGated(`${TAILNET_PAGE}/guide`, stubActions(), {
      level: 'nothing', allowed: [], autoUpdate: false, offFrom: 'local',
    });
    await act(async () => { button(`Enable networking and allow Tailscale (${TAILNET})`)!.click(); });
    await act(async () => {});
    expect(command).toHaveBeenCalledWith('setNetworkPolicy', {
      policy: { level: 'local', allowed: [TAILNET], autoUpdate: false },
    });
  });

  it('closes an open preview whose network is removed, and keeps one a change leaves allowed', async () => {
    const { createProxy, emit } = await renderGated(`${TAILNET_PAGE}/guide`, stubActions(), {
      level: 'local', allowed: [TAILNET], autoUpdate: false,
    });
    const framed = container.querySelector('iframe');
    expect(framed?.getAttribute('src')).toBe(`${PROXY}/guide`);

    // Another window adds a network, which can close nothing: no need to ask.
    const asked = createProxy.mock.calls.length;
    await act(async () => { emit({ level: 'local', allowed: [TAILNET, '10.0.0.0/8'], autoUpdate: false }); });
    await act(async () => {});
    expect(createProxy.mock.calls.length).toBe(asked);
    expect(container.querySelector('iframe')).toBe(framed);

    // Settings removes it: the preview gives way to the warning.
    await act(async () => { emit({ level: 'local', allowed: ['10.0.0.0/8'], autoUpdate: false }); });
    await act(async () => {});
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.textContent).toContain('Page on another device');
  });

  it('asks again when a network is removed while a Reload is in flight', async () => {
    const { createProxy, emit } = await renderGated(`${TAILNET_PAGE}/guide`, stubActions(), {
      level: 'local', allowed: [TAILNET], autoUpdate: false,
    });
    expect(container.querySelector('iframe')?.getAttribute('src')).toBe(`${PROXY}/guide`);

    // The host answers the Reload under the networks it read before Settings removes one.
    const answer = createProxy.getMockImplementation()!;
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    createProxy.mockImplementationOnce(async (target: string) => {
      const result = answer(target);
      await held;
      return result;
    });
    await act(async () => { getAgentBrowserScreenController('iframe-external')!.chromeActions.reload(); });
    const asked = createProxy.mock.calls.length;
    await act(async () => { emit({ level: 'local', allowed: [], autoUpdate: false }); });
    await act(async () => { release(); });
    await act(async () => {});
    expect(createProxy.mock.calls.length).toBe(asked + 1);
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.textContent).toContain('Page on another device');
  });

  it('offers no Allow for a public page, only agent-browser, the browser, and Cancel', async () => {
    await renderGated(`${EXTERNAL}/guide`);
    expect(container.textContent).toContain('Website on the internet');
    expect(Array.from(container.querySelectorAll('button')).map((b) => b.textContent?.trim()))
      .toEqual(['Open in agent-browser', 'Open in browser', 'Cancel']);
  });

  it('offers the webview first where the host has pane webviews', async () => {
    const onSwapRenderMode = vi.fn();
    await renderGated(`${EXTERNAL}/guide`, stubActions({ onSwapRenderMode }), undefined, true);
    expect(Array.from(container.querySelectorAll('button')).map((b) => b.textContent?.trim()))
      .toEqual(['Open in webview', 'Open in agent-browser', 'Open in browser', 'Cancel']);
    await act(async () => { button('Open in webview')!.click(); });
    expect(onSwapRenderMode).toHaveBeenCalledExactlyOnceWith('iframe-external', 'webview');
  });

  it('offers no Allow for a private network this computer is not on, naming Settings instead', async () => {
    await renderGated('http://192.168.50.7/');
    expect(container.textContent).toContain('add its range in Settings → Network');
    expect(button('Open in agent-browser')).toBeDefined();
    expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.startsWith('Allow'))).toBe(false);
  });

  it('declines on Esc, the one key its prompt answers', async () => {
    const onKill = vi.fn();
    await renderGated(`${EXTERNAL}/guide`, stubActions({ onKill }));
    const prompt = container.querySelector<HTMLElement>('[data-pane-dialog]')!;
    act(() => focusSession('iframe-external', true));
    expect(document.activeElement).toBe(prompt);
    act(() => prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(onKill).toHaveBeenCalledWith('iframe-external');
  });

  it('opens the browser and closes the pane on Open in browser when there is no page to go back to', async () => {
    const onKill = vi.fn();
    const { openExternal } = await renderGated(`${EXTERNAL}/guide`, stubActions({ onKill }));
    await act(async () => { button('Open in browser')!.click(); });
    expect(openExternal).toHaveBeenCalledWith(`${EXTERNAL}/guide`);
    expect(onKill).toHaveBeenCalledWith('iframe-external');
  });

  it('follows a redirect off the proxy through the gate, in place of the page that redirected', async () => {
    const onKill = vi.fn();
    const { createProxy, writes } = await renderGated('http://localhost:5173/app', stubActions({ onKill }));
    expect(container.querySelector('iframe')).not.toBeNull();
    // A page that is not http(s) never reaches the gate.
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { source: ownFrame(), origin: PROXY, data: { __dormouse: 'navigate', url: 'javascript:alert(1)' } }));
    });
    expect(writes).toEqual([]);

    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { source: ownFrame(),
        origin: PROXY, data: { __dormouse: 'navigate', url: `${EXTERNAL}/login`, from: `${PROXY}/app` },
      }));
    });
    expect(writes).toEqual([{ url: `${EXTERNAL}/login` }]);
    expect(createProxy).toHaveBeenLastCalledWith(`${EXTERNAL}/login`, expect.any(String));
    expect(container.textContent).toContain('Website on the internet');
    // The redirecting entry was replaced, so there is nothing to go back to.
    await act(async () => { button('Cancel')!.click(); });
    expect(onKill).toHaveBeenCalledWith('iframe-external');
  });

  it('goes back on Cancel to the page that led off the proxy', async () => {
    const onKill = vi.fn();
    const { writes } = await renderGated('http://localhost:5173/app', stubActions({ onKill }));
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { source: ownFrame(), origin: PROXY, data: { __dormouse: 'location', url: `${PROXY}/app/page` } }));
    });
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { source: ownFrame(),
        origin: PROXY, data: { __dormouse: 'navigate', url: `${EXTERNAL}/login`, from: `${PROXY}/elsewhere` },
      }));
    });
    await act(async () => { button('Cancel')!.click(); });
    expect(onKill).not.toHaveBeenCalled();
    expect(writes.at(-1)).toEqual({ url: 'http://localhost:5173/app/page' });
    expect(container.querySelector('iframe')).not.toBeNull();
  });
});

describe('a Tool run\'s first load', () => {
  const BARE = 'http://example.test/cap/view?x=1';
  const FIRST = `${BARE}&rehydrate=${encodeURIComponent('{"v":1,"fragment":"h"}')}`;

  /** A Tool panel whose param writes land in its own params, as the Wall's do. */
  async function renderTool(id: string) {
    const { platform } = installBrowserHost();
    const createProxy = vi.fn<CreateIframeProxyUrl>(async (url) => ({ ok: true as const, url: url.replace('http://example.test', PROXY) }));
    platform.createIframeProxyUrl = createProxy;
    const written: Record<string, unknown>[] = [];
    let current: Record<string, unknown> = { surfaceType: 'tool', command: 'x', url: BARE, toolFirstLoad: FIRST };
    function Tool() {
      const [params, setParams] = useState(current);
      const paneWrite: PaneWriteActions = {
        updateParams: (_id, patch) => { written.push(patch); setParams(prev => (current = { ...prev, ...patch })); },
        setTitle: () => {},
      };
      return <PaneWriteContext.Provider value={paneWrite}><IframePanel id={id} title="viewer" params={params} /></PaneWriteContext.Provider>;
    }
    await act(async () => {
      root.render(<StrictMode><WallActionsContext.Provider value={stubActions()}><Tool /></WallActionsContext.Provider></StrictMode>);
    });
    return { createProxy, written, params: () => current, chrome: () => getAgentBrowserScreenController(id)! };
  }

  it('opens the held state once, never in the URL it remembers, and reloads bare', async () => {
    const { createProxy, params, chrome } = await renderTool('tool-first-load');
    expect(new Set(createProxy.mock.calls.map(([url]) => url))).toEqual(new Set([FIRST]));
    expect(container.querySelector('iframe')!.src).toBe(FIRST.replace('http://example.test', PROXY));
    expect(params().toolFirstLoad).toBeUndefined();
    expect(params().url).toBe(BARE);
    // The page reports its address before it drops the parameter: remembered without it.
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { source: ownFrame(), origin: PROXY, data: { __dormouse: 'location', url: FIRST.replace('http://example.test', PROXY), loaded: true } }));
    });
    expect(chrome().chrome().url).toBe(BARE);
    await act(async () => chrome().chromeActions.reload());
    expect(createProxy.mock.calls.at(-1)![0]).toBe(BARE);
    expect(params().url).toBe(BARE);
  });
});
