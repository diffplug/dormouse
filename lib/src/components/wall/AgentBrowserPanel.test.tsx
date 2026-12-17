/**
 * @vitest-environment jsdom
 */
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakePtyAdapter, setPlatform } from '../../lib/platform';
import type { PaneProps } from './pane-props';
import { AgentBrowserPanel } from './AgentBrowserPanel';
import { getAgentBrowserScreenController } from './agent-browser-screen';
import {
  closeBrowserSurface,
  disposeAgentBrowserSurfaceController,
  disposeAllAgentBrowserSurfaceControllers,
  getAgentBrowserSurfaceController,
  handOverBrowserStream,
  HIDDEN_PARK_DELAY_MS,
} from './agent-browser-surface-controller';
import type { RenderMode } from './agent-browser-screen';
import { ModeContext, PaneWriteContext, SelectedIdContext, WallActionsContext, WorkspaceActiveContext, WorkspaceShownContext, ZoomedIdContext, type PaneWriteActions } from './wall-context';
import { setHostShown } from '../../lib/host-shown';
import { installBrowserHost, stubWallActions as stubActions } from './wall-test-utils';
import { encodeViewerFrame } from '../../lib/platform/browser-automation';
import { focusSession } from '../../lib/terminal-registry';
import { _reopenRecordsForTesting, _resetReopenStackForTesting } from '../../lib/reopen-stack';
import { createWorkspace, getWorkspacesSnapshot, pinSidebar, resetWorkspaces } from '../../lib/workspace-store';
import { declareSidebarMenuChord } from './keyboard/chords';

// Any test host counts as a Mac for the forwarder's ⌘A exemption.
vi.mock('../../lib/select-all', () => ({ isMacSelectAll: (e: KeyboardEvent) => e.type === 'keydown' && e.metaKey && e.key === 'a' }));
// The Cmd+A case is a Mac's: its editing chords take Cmd, not Ctrl.
vi.mock('../../lib/platform', async (importOriginal) => ({ ...await importOriginal<typeof import('../../lib/platform')>(), IS_MAC: true }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

type TestPanelParams = {
  surfaceType: string;
  renderMode?: string;
  session: string;
  stream?: number;
  url?: string;
  cwd?: string;
};

const DEFAULT_PARAMS: TestPanelParams = { surfaceType: 'browser', session: 'browser-session' };

/** The operations that drive a live browser, rather than bind or view one. */
const DRIVES = new Set(['navigate', 'history', 'tab', 'viewport', 'close']);

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}


function paneProps(id: string, params: TestPanelParams = DEFAULT_PARAMS): PaneProps {
  const props = { id, title: 'Browser', params };
  handOverFixtureStream(props);
  return props;
}

// The panel's title/param writes route through PaneWriteContext now; forward
// updateParams' patch to the test's mock so its assertions stay unchanged.
function paneWriteFor(updateParameters: (patch: Record<string, unknown>) => void): PaneWriteActions {
  return { updateParams: (_id, patch) => updateParameters(patch), setTitle: () => {} };
}

class WebSocketMock {
  static instances: WebSocketMock[] = [];
  static OPEN = 1;

  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readyState = 1;
  sent: string[] = [];

  constructor(public url: string) {
    WebSocketMock.instances.push(this);
    queueMicrotask(() => this.onopen?.(new Event('open')));
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = 3;
    this.onclose?.(new CloseEvent('close'));
  }

  emitMessage(data: string | ArrayBuffer) {
    this.onmessage?.({ data } as MessageEvent);
  }
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverMock);
  vi.stubGlobal('WebSocket', WebSocketMock);
  WebSocketMock.instances = [];
  // A host granting every viewer socket, at the stream's number as its port.
  installBrowserHost();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  // Controllers now outlive panel unmount and this suite reuses the id
  // 'ab-panel', so release them or the next test would reuse a stale controller
  // bound to old platform mocks.
  disposeAllAgentBrowserSurfaceControllers();
  handedOver.clear();
  _resetReopenStackForTesting();
  container.remove();
  vi.restoreAllMocks();
  setPlatform(new FakePtyAdapter());
});

// `dor` hands a stream port straight to the Surface's controller, never
// through params. These fixtures carry it in their params, so hand each new one
// over the way the Wall does, with the params the command refreshed.
const handedOver = new Map<string, number>();
function handOverFixtureStream({ id, params }: PaneProps): void {
  const fixture = params as TestPanelParams | undefined;
  if (fixture?.stream === undefined || handedOver.get(id) === fixture.stream) return;
  handedOver.set(id, fixture.stream);
  handOverBrowserStream(id, { ...fixture, renderMode: fixture.renderMode as RenderMode | undefined }, fixture.stream);
}

/** `selected`: the pane is selected in passthrough, holding the keyboard. */
async function renderPanel(
  props: PaneProps = paneProps('ab-panel'),
  updateParameters: (patch: Record<string, unknown>) => void = () => {},
  selected = false,
): Promise<void> {
  const panel = <AgentBrowserPanel {...props} />;
  await act(async () => {
    root.render(
      <StrictMode>
        <PaneWriteContext.Provider value={paneWriteFor(updateParameters)}>
          <WallActionsContext.Provider value={stubActions()}>
            {selected ? (
              <ModeContext.Provider value="passthrough">
                <SelectedIdContext.Provider value={props.id}>{panel}</SelectedIdContext.Provider>
              </ModeContext.Provider>
            ) : panel}
          </WallActionsContext.Provider>
        </PaneWriteContext.Provider>
      </StrictMode>,
    );
  });
}

describe('AgentBrowserPanel placeholders', () => {
  // A bare `dor agent-browser open` drives the caller's default key, which for a keyed or
  // GUI-launched pane is a different browser; the internal session name means
  // nothing to the person reading it.
  it.each([
    ['agent-browser-screencast', 'dor agent-browser'],
    ['playwright-screencast', 'dor playwright'],
  ])('names this pane in its command, never the raw session (%s)', async (renderMode, cli) => {
    setPlatform(new FakePtyAdapter());
    await act(async () => {
      root.render(
        <PaneWriteContext.Provider value={paneWriteFor(() => {})}>
          <WallActionsContext.Provider value={stubActions()}>
            <AgentBrowserPanel {...paneProps('surface:7', { surfaceType: 'browser', renderMode, session: 'dormouse_1_gui-5f3a' })} />
          </WallActionsContext.Provider>
        </PaneWriteContext.Provider>,
      );
    });

    expect(container.textContent).toContain(`run ${cli} --surface surface:7 open <url>`);
    expect(container.textContent).not.toContain('dormouse_1_gui-5f3a');
  });
});

describe('AgentBrowserPanel render mode controller', () => {
  it('relaunches screencast sessions as popout and publishes the mode immediately', async () => {
    const updateParameters = vi.fn();
    const host = installBrowserHost({
      launch: async () => ({ ok: true, stream: 3456 }),
      attach: async () => ({ ok: true, stream: 1234 }),
    });

    await renderPanel(paneProps('ab-panel'), updateParameters);

    await act(async () => {
      getAgentBrowserScreenController('ab-panel')?.actions.setRenderMode?.('agent-browser-popout');
    });

    expect(host.requests('launch')).toEqual([{ provider: 'agent-browser', binding: { session: 'browser-session' }, op: 'launch', headed: true }]);
    expect(updateParameters).toHaveBeenCalledWith({ renderMode: 'agent-browser-popout' });
    expect(getAgentBrowserScreenController('ab-panel')?.snapshot().renderMode).toBe('agent-browser-popout');
    expect(container.textContent).toContain('This browser is running in a separate window.');
    expect(WebSocketMock.instances.some((ws) => ws.url === 'ws://127.0.0.1:3456')).toBe(true);
  });

  it('relaunches popped-out sessions back into screencast', async () => {
    const updateParameters = vi.fn();
    const host = installBrowserHost({
      launch: async () => ({ ok: true, stream: 4567 }),
      attach: async () => ({ ok: true, stream: 1234 }),
    });

    await renderPanel(
      paneProps('ab-panel', { surfaceType: 'browser', renderMode: 'agent-browser-popout', session: 'browser-session' }),
      updateParameters,
    );

    expect(getAgentBrowserScreenController('ab-panel')?.snapshot().renderMode).toBe('agent-browser-popout');

    await act(async () => {
      getAgentBrowserScreenController('ab-panel')?.actions.setRenderMode?.('agent-browser-screencast');
    });

    expect(host.requests('launch')).toEqual([expect.objectContaining({ provider: 'agent-browser', binding: { session: 'browser-session' }, op: 'launch', headed: false })]);
    expect(updateParameters).toHaveBeenCalledWith({ renderMode: 'agent-browser-screencast' });
    expect(getAgentBrowserScreenController('ab-panel')?.snapshot().renderMode).toBe('agent-browser-screencast');
  });

  it('pop-in uses the latest observed headed-window tab URL over stale params', async () => {
    const updateParameters = vi.fn();
    const host = installBrowserHost({
      launch: async () => ({ ok: true, stream: 4567 }),
      attach: async () => ({ ok: true, stream: 1234 }),
    });

    await renderPanel(
      paneProps('ab-panel', {
        surfaceType: 'browser',
        renderMode: 'agent-browser-popout',
        session: 'browser-session',
        stream: 1111,
        url: 'https://google.com/',
      }),
      updateParameters,
    );

    await act(async () => {
      WebSocketMock.instances[0]?.emitMessage(JSON.stringify({
        type: 'tabs',
        tabs: [{ tabId: 'tab-1', title: 'Example Domain', url: 'https://example.com/', active: true }],
      }));
    });

    expect(updateParameters).toHaveBeenCalledWith({ url: 'https://example.com/' });

    await act(async () => {
      getAgentBrowserScreenController('ab-panel')?.actions.setRenderMode?.('agent-browser-screencast');
    });

    expect(host.requests('launch')).toEqual([expect.objectContaining({
      provider: 'agent-browser', binding: { session: 'browser-session' }, op: 'launch', url: 'https://example.com/', headed: false,
    })]);
  });

  it('mirrors popped-out stream tab URL updates when the stream reports id instead of tabId', async () => {
    const updateParameters = vi.fn();
    installBrowserHost({ attach: async () => ({ ok: true, stream: 1234 }) });

    await renderPanel(
      paneProps('ab-panel', {
        surfaceType: 'browser',
        renderMode: 'agent-browser-popout',
        session: 'browser-session',
        stream: 1111,
        url: 'https://google.com/',
      }),
      updateParameters,
    );

    await act(async () => {
      WebSocketMock.instances[0]?.emitMessage(JSON.stringify({
        type: 'tabs',
        tabs: [{ id: 'tab-1', title: 'Example Domain', url: 'https://example.com/', active: true }],
      }));
    });

    expect(updateParameters).toHaveBeenCalledWith({ url: 'https://example.com/' });
  });

  it('mirrors a popped-out window\'s tabs as the host observes them, holding no CDP itself', async () => {
    const updateParameters = vi.fn();
    const host = installBrowserHost({ attach: async () => ({ ok: true, stream: 1234 }) });

    await renderPanel(
      paneProps('ab-panel', {
        surfaceType: 'browser',
        renderMode: 'agent-browser-popout',
        session: 'browser-session',
        stream: 1111,
        url: 'https://google.com/',
      }),
      updateParameters,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Its one socket is the host's viewer, told it shows a headed window.
    expect(host.requests('view')).toEqual([{ provider: 'agent-browser', binding: { session: 'browser-session' }, op: 'view', stream: 1111, headed: true }]);
    expect(WebSocketMock.instances.map((ws) => ws.url)).toEqual(['ws://127.0.0.1:1111']);

    await act(async () => {
      WebSocketMock.instances[0].emitMessage(JSON.stringify({ type: 'tabs', tabs: [
        { tabId: 't1', title: 'Example Domain', url: 'https://example.com/', active: false },
        { tabId: 'C0FFEE', title: 'New Tab', url: 'chrome://newtab/', active: false },
        { tabId: 't2', title: 'Docs', url: 'https://example.com/docs', active: true },
      ] }));
    });

    expect(updateParameters).toHaveBeenCalledWith({ url: 'https://example.com/docs', tabs: ['https://example.com/', 'https://example.com/docs'], activeTab: 1 });
  });

  it('actively selects a newly opened tab when the stream does not mark it active', async () => {
    const host = installBrowserHost();

    await renderPanel(paneProps('ab-panel', { surfaceType: 'browser', session: 'browser-session', stream: 1111 }));
    // The pane's own click opens it: only then is a new tab followed.
    getAgentBrowserSurfaceController('ab-panel')!.send({ type: 'input_mouse', eventType: 'mousePressed', x: 1, y: 1, button: 'left', buttons: 1, clickCount: 1, modifiers: 0 });

    await act(async () => {
      WebSocketMock.instances.at(-1)?.emitMessage(JSON.stringify({
        type: 'tabs',
        tabs: [{ tabId: 't1', title: 'Dormouse', url: 'https://dormouse.sh/', active: true }],
      }));
    });

    await act(async () => {
      WebSocketMock.instances.at(-1)?.emitMessage(JSON.stringify({
        type: 'tabs',
        tabs: [
          { tabId: 't1', title: 'Dormouse', url: 'https://dormouse.sh/', active: true },
          { tabId: 't2', title: 'GitHub', url: 'https://github.com/diffplug/dormouse', active: false },
        ],
      }));
    });

    expect(host.requests('tab')).toContainEqual({ provider: 'agent-browser', binding: { session: 'browser-session' }, op: 'tab', action: 'select', tabId: 't2' });
  });

  it('does not force-select a provisional new tab that already reports active', async () => {
    const host = installBrowserHost();

    await renderPanel(paneProps('ab-panel', { surfaceType: 'browser', session: 'browser-session', stream: 1111 }));

    await act(async () => {
      WebSocketMock.instances.at(-1)?.emitMessage(JSON.stringify({
        type: 'tabs',
        tabs: [{ tabId: 't1', title: 'Dormouse', url: 'https://dormouse.sh/', active: true }],
      }));
    });

    await act(async () => {
      WebSocketMock.instances.at(-1)?.emitMessage(JSON.stringify({
        type: 'tabs',
        tabs: [
          { tabId: 't1', title: 'Dormouse', url: 'https://dormouse.sh/', active: false },
          { tabId: 't2', title: 'Dormouse', url: 'https://dormouse.sh/', active: true },
        ],
      }));
    });

    expect(host.browser.mock.calls.map(([request]) => request.op).filter((op) => DRIVES.has(op))).toEqual([]);
  });

  it('selects a provisional new tab after it reaches its destination if it is not active', async () => {
    const host = installBrowserHost();

    await renderPanel(paneProps('ab-panel', { surfaceType: 'browser', session: 'browser-session', stream: 1111 }));
    // The pane's own click opens it: only then is a new tab followed.
    getAgentBrowserSurfaceController('ab-panel')!.send({ type: 'input_mouse', eventType: 'mousePressed', x: 1, y: 1, button: 'left', buttons: 1, clickCount: 1, modifiers: 0 });

    await act(async () => {
      WebSocketMock.instances.at(-1)?.emitMessage(JSON.stringify({
        type: 'tabs',
        tabs: [{ tabId: 't1', title: 'Dormouse', url: 'https://dormouse.sh/', active: true }],
      }));
    });

    await act(async () => {
      WebSocketMock.instances.at(-1)?.emitMessage(JSON.stringify({
        type: 'tabs',
        tabs: [
          { tabId: 't1', title: 'Dormouse', url: 'https://dormouse.sh/', active: false },
          { tabId: 't2', title: 'Dormouse', url: 'https://dormouse.sh/', active: true },
        ],
      }));
    });

    await act(async () => {
      WebSocketMock.instances.at(-1)?.emitMessage(JSON.stringify({
        type: 'tabs',
        tabs: [
          { tabId: 't1', title: 'Dormouse', url: 'https://dormouse.sh/', active: true },
          { tabId: 't2', title: 'GitHub', url: 'https://github.com/diffplug/dormouse', active: false },
        ],
      }));
    });

    expect(host.requests('tab')).toContainEqual({ provider: 'agent-browser', binding: { session: 'browser-session' }, op: 'tab', action: 'select', tabId: 't2' });
  });

  it('keeps the last known active tab when the stream emits a transient empty tab list', async () => {
    const updateParameters = vi.fn();
    await renderPanel(
      paneProps('ab-panel', { surfaceType: 'browser', session: 'browser-session', stream: 1111 }),
      updateParameters,
    );

    await act(async () => {
      WebSocketMock.instances.at(-1)?.emitMessage(JSON.stringify({
        type: 'tabs',
        tabs: [{ tabId: 't2', title: 'GitHub', url: 'https://github.com/diffplug/dormouse', active: true }],
      }));
    });

    expect(getAgentBrowserScreenController('ab-panel')?.chrome().url).toBe('https://github.com/diffplug/dormouse');

    await act(async () => {
      WebSocketMock.instances.at(-1)?.emitMessage(JSON.stringify({ type: 'tabs', tabs: [] }));
    });

    expect(getAgentBrowserScreenController('ab-panel')?.chrome().url).toBe('https://github.com/diffplug/dormouse');
  });

  it('swaps straight to iframe with no extra tabs (no confirm gate)', async () => {
    const onSwapRenderMode = vi.fn();
    await act(async () => {
      root.render(
        <StrictMode>
          <WallActionsContext.Provider value={stubActions({ onSwapRenderMode })}>
            <AgentBrowserPanel {...paneProps('ab-panel')} />
          </WallActionsContext.Provider>
        </StrictMode>,
      );
    });

    // A single-tab (here zero-tab) session has nothing to lose, so the swap is
    // issued immediately; the ≥2-tab confirm gate is the next test.
    await act(async () => {
      getAgentBrowserScreenController('ab-panel')?.actions.setRenderMode?.('iframe');
    });

    expect(onSwapRenderMode).toHaveBeenCalledWith('ab-panel', 'iframe');
  });

  it('swaps to the other provider at once, whatever its tabs, and asks first only before a single-page view would close some', async () => {
    const onSwapRenderMode = vi.fn();
    await act(async () => {
      root.render(
        <WallActionsContext.Provider value={stubActions({ onSwapRenderMode })}>
          <AgentBrowserPanel {...paneProps('ab-panel', { surfaceType: 'browser', session: 'browser-session', stream: 1111 })} />
        </WallActionsContext.Provider>,
      );
    });
    await act(async () => {
      WebSocketMock.instances.at(-1)?.emitMessage(JSON.stringify({
        type: 'tabs',
        tabs: [
          { tabId: 't1', title: 'Dormouse', url: 'https://dormouse.sh/', active: true },
          { tabId: 't2', title: 'GitHub', url: 'https://github.com/diffplug/dormouse', active: false },
        ],
      }));
    });
    const gate = () => document.querySelector<HTMLButtonElement>('[data-modal-key="1"]');

    const viewport = { mode: 'fixed', width: 800, height: 600 } as const;
    await act(async () => {
      getAgentBrowserScreenController('ab-panel')?.actions.setRenderMode?.('playwright-screencast', { viewport });
    });
    expect(gate()).toBeNull();
    expect(onSwapRenderMode).toHaveBeenCalledExactlyOnceWith('ab-panel', 'playwright-screencast', viewport);

    await act(async () => {
      getAgentBrowserScreenController('ab-panel')?.actions.setRenderMode?.('iframe');
    });
    expect(onSwapRenderMode).toHaveBeenCalledTimes(1);
    expect(gate()?.textContent).toBe('[1] Continue and close 1 other tab');
    await act(async () => {
      gate()!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: '1' }));
    });
    expect(onSwapRenderMode).toHaveBeenLastCalledWith('ab-panel', 'iframe');
  });
});

// Clicking the confirm in a pane another pane's terminal had selects this pane,
// whose passthrough focus would otherwise land on its frame, deaf to the confirm.
it('hands the focus its pane takes on selection to an open swap confirm', async () => {
  const other = document.body.appendChild(document.createElement('textarea'));
  other.className = 'xterm-helper-textarea';
  const props = paneProps('ab-panel', { surfaceType: 'browser', session: 'browser-session', stream: 2222 });
  const render = (selectedId: string) => root.render(
    <WallActionsContext.Provider value={stubActions()}>
      <ModeContext.Provider value="passthrough">
        <SelectedIdContext.Provider value={selectedId}><AgentBrowserPanel {...props} /></SelectedIdContext.Provider>
      </ModeContext.Provider>
    </WallActionsContext.Provider>,
  );
  try {
    await act(async () => render('other-pane'));
    await act(async () => {
      WebSocketMock.instances.at(-1)?.emitMessage(JSON.stringify({ type: 'tabs', tabs: [
        { tabId: 't1', title: 'Dormouse', url: 'https://dormouse.sh/', active: true },
        { tabId: 't2', title: 'GitHub', url: 'https://github.com/diffplug/dormouse', active: false },
      ] }));
    });
    await act(async () => { getAgentBrowserScreenController('ab-panel')?.actions.setRenderMode?.('iframe'); });
    act(() => other.focus());
    await act(async () => render('ab-panel'));
    expect(document.activeElement?.textContent).toBe('[1] Continue and close 1 other tab');
    // Already inside, it stays where the user put it.
    const cancel = [...document.querySelectorAll('button')].find(button => button.textContent === '[Esc] Cancel')!;
    act(() => cancel.focus());
    await act(async () => render('other-pane'));
    await act(async () => render('ab-panel'));
    expect(document.activeElement).toBe(cancel);
  } finally {
    other.remove();
  }
});

describe('AgentBrowserPanel Playwright params', () => {
  // `dor playwright open --headed` relaunches the native browser outside Dormouse; the
  // Wall records the host-reported mode (and a fresh viewer port) in params,
  // which reach the controller only through this panel.
  it('follows a native headed relaunch and its cwd, and never sizes the headed window', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
    const host = installBrowserHost();
    // Every operation that drives the browser.
    const commands = () => host.browser.mock.calls.map(([request]) => request.op).filter((op) => DRIVES.has(op));
    const stream = (port: number) => WebSocketMock.instances.findLast((ws) => ws.url === `ws://127.0.0.1:${port}`)!;
    // The pane sizes the host was asked to sync each stream's browser to.
    const synced = (port: number) => stream(port).sent.map((raw) => JSON.parse(raw))
      .filter((message) => message.type === 'sync').map(({ width, height, dpr }) => `${width}x${height}@${dpr}`);
    const params = { surfaceType: 'browser', renderMode: 'playwright-screencast', session: 'app', cwd: '/first', stream: 4321, browserViewport: { mode: 'pane-sync' } } as const;

    await renderPanel(paneProps('pw-panel', params));
    await vi.waitFor(() => expect(synced(4321)).toContain('800x600@1'));
    await act(async () => { stream(4321).emitMessage(JSON.stringify({ type: 'status', connected: true, screencasting: true })); });
    host.browser.mockClear();

    await renderPanel(paneProps('pw-panel', { ...params, renderMode: 'playwright-popout', stream: 4322 }));
    expect(getAgentBrowserScreenController('pw-panel')?.snapshot().renderMode).toBe('playwright-popout');
    expect(container.textContent).toContain('This browser is running in a separate window.');
    expect(commands()).toEqual([]);
    expect(synced(4322)).toEqual([]);
    // The old browser's status is not the new window's: a disconnect before
    // the new stream reports is not the user closing that window.
    await act(async () => { stream(4322).emitMessage(JSON.stringify({ type: 'status', connected: false, screencasting: false })); });
    expect(host.requests('launch')).toEqual([]);

    await renderPanel(paneProps('pw-panel', { ...params, cwd: '/second', stream: 4323 }));
    expect(getAgentBrowserScreenController('pw-panel')?.snapshot().renderMode).toBe('playwright-screencast');
    await vi.waitFor(() => expect(synced(4323)).toContain('800x600@1'));
    // The browser it views runs in the new directory.
    expect(host.requests('view').at(-1)).toMatchObject({ binding: { cwd: '/second' }, stream: 4323 });
  });

  it('keeps its own mode write over params that predate it', async () => {
    const host = installBrowserHost({ launch: async () => ({ ok: true, stream: 4330 }) });
    const updateParameters = vi.fn();
    const popped = { surfaceType: 'browser', renderMode: 'playwright-popout', session: 'app', cwd: '/p', stream: 4321 };
    await renderPanel(paneProps('pw-panel', popped), updateParameters);
    const stream = WebSocketMock.instances.findLast((ws) => ws.url === 'ws://127.0.0.1:4321')!;
    await act(async () => { stream.emitMessage(JSON.stringify({ type: 'status', connected: true, screencasting: false })); });

    // Minimized, the user closes the headed window: auto-revert pops the pane
    // back in and buffers its `renderMode` write until the next attach.
    await act(async () => { root.render(<div />); });
    await act(async () => { stream.emitMessage(JSON.stringify({ type: 'status', connected: false, screencasting: false })); });
    expect(host.requests('launch')).toEqual([expect.objectContaining({
      provider: 'playwright', binding: expect.objectContaining({ session: 'app' }), op: 'launch', headed: false,
    })]);
    expect(updateParameters).not.toHaveBeenCalledWith(expect.objectContaining({ renderMode: 'playwright-screencast' }));

    // Reattached with the params the store still held: they predate the write.
    await renderPanel(paneProps('pw-panel', popped), updateParameters);
    expect(updateParameters).toHaveBeenCalledWith(expect.objectContaining({ renderMode: 'playwright-screencast' }));
    expect(getAgentBrowserScreenController('pw-panel')?.snapshot().renderMode).toBe('playwright-screencast');

    // Once params show it, a later host report is followed again.
    await renderPanel(paneProps('pw-panel', { ...popped, renderMode: 'playwright-screencast', stream: 4330 }), updateParameters);
    await renderPanel(paneProps('pw-panel', { ...popped, stream: 4331 }), updateParameters);
    expect(getAgentBrowserScreenController('pw-panel')?.snapshot().renderMode).toBe('playwright-popout');
  });
});

describe('AgentBrowserPanel across a provider change', () => {
  // A minimized pane keeps this view mounted while its Wall restores a failed
  // cross-provider swap in place: same id, the other provider's params.
  function withBothProviders() {
    installBrowserHost();
  }
  const pw = { surfaceType: 'browser', renderMode: 'playwright-screencast', session: 'failed-swap', stream: 4400 };
  const ab = { surfaceType: 'browser', renderMode: 'agent-browser-screencast', session: 'relaunched', stream: 4401 };

  it('takes a fresh controller when the Wall disposes the old one and restores the other provider', async () => {
    withBothProviders();
    await renderPanel(paneProps('swap-panel', pw));
    const failed = getAgentBrowserSurfaceController('swap-panel');
    await act(async () => { disposeAgentBrowserSurfaceController('swap-panel'); });
    await renderPanel(paneProps('swap-panel', ab));

    const restored = getAgentBrowserSurfaceController('swap-panel');
    expect(restored).not.toBeNull();
    expect(restored).not.toBe(failed);
    expect(getAgentBrowserScreenController('swap-panel')?.snapshot().renderMode).toBe('agent-browser-screencast');
    // The relaunched session's binding reaches the live controller.
    await act(async () => { await Promise.resolve(); });
    expect(WebSocketMock.instances.some((ws) => ws.url.includes('4401'))).toBe(true);
  });

  it('replaces a controller of the other provider even when nothing disposed it', async () => {
    withBothProviders();
    await renderPanel(paneProps('swap-panel', pw));
    const failed = getAgentBrowserSurfaceController('swap-panel')!;
    // No port handover, which would acquire the controller itself.
    await renderPanel(paneProps('swap-panel', { ...ab, stream: undefined }));
    await act(async () => { await Promise.resolve(); });
    expect(getAgentBrowserSurfaceController('swap-panel')).not.toBe(failed);
    expect(getAgentBrowserScreenController('swap-panel')?.snapshot().renderMode).toBe('agent-browser-screencast');
    // The replaced one is released, its stream with it.
    expect(WebSocketMock.instances.filter((ws) => ws.url.includes('4400')).every((ws) => ws.readyState === 3)).toBe(true);
  });
});

describe('AgentBrowserPanel after its controller is released', () => {
  it('takes a fresh controller for the params that follow, and none for the release alone', async () => {
    const host = installBrowserHost({ attach: async () => ({ ok: true, stream: 4402 }) });
    const first = { surfaceType: 'browser', renderMode: 'agent-browser-screencast', session: 'first-run', stream: 4400 };
    await renderPanel(paneProps('released-panel', first));
    const released = getAgentBrowserSurfaceController('released-panel');

    // A kill releases it as the pane starts to fade: nothing comes back.
    await act(async () => { await closeBrowserSurface('released-panel', first); });
    expect(getAgentBrowserSurfaceController('released-panel')).toBeNull();

    // A Tool's next run names a new session on the same Surface.
    await renderPanel(paneProps('released-panel', { surfaceType: 'browser', renderMode: 'agent-browser-screencast', session: 'next-run' }));
    await act(async () => { await Promise.resolve(); });
    const next = getAgentBrowserSurfaceController('released-panel');
    expect(next).not.toBeNull();
    expect(next).not.toBe(released);
    expect(host.requests('attach')).toContainEqual(expect.objectContaining({ binding: { session: 'next-run' } }));
  });
});

describe('AgentBrowserPanel visibility parking', () => {
  // A surface is hidden (`useSurfaceVisibility`) by a backgrounded window, a
  // webview the host reports hidden, a hidden Workspace, another leaf zoomed over
  // it, or a PARKED leaf — minimized, so mounted but out of the tree
  // (docs/specs/tiling-engine.md → "Parked leaves"). A window transition is a
  // `visibilitychange` event, driven here by overriding `document.visibilityState`;
  // the host's report goes through `setHostShown`; the Workspace, zoom, and park
  // transitions are driven by re-rendering.
  function setDocumentHidden(hidden: boolean): void {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (hidden ? 'hidden' : 'visible'),
    });
  }

  async function renderVisibilityPanel(
    params: TestPanelParams,
  ): Promise<{
    setVisible: (visible: boolean) => void;
    setParked: (parked: boolean) => void;
    setWorkspaceShown: (shown: boolean) => void;
    setZoomed: (zoomedId: string | null) => void;
  }> {
    setDocumentHidden(false); // mount on-screen
    const render = (parked: boolean, workspaceShown = true, zoomedId: string | null = null) => {
      root.render(
        <StrictMode>
          <WorkspaceShownContext.Provider value={workspaceShown}>
            <ZoomedIdContext.Provider value={zoomedId}>
              <PaneWriteContext.Provider value={paneWriteFor(() => {})}>
                <WallActionsContext.Provider value={stubActions()}>
                  <AgentBrowserPanel {...paneProps('ab-panel', params)} parked={parked} />
                </WallActionsContext.Provider>
              </PaneWriteContext.Provider>
            </ZoomedIdContext.Provider>
          </WorkspaceShownContext.Provider>
        </StrictMode>,
      );
    };
    await act(async () => { render(false); });
    return {
      setZoomed: (zoomedId) => { render(false, true, zoomedId); },
      setVisible: (visible) => {
        setDocumentHidden(!visible);
        document.dispatchEvent(new Event('visibilitychange'));
      },
      setParked: (parked) => { render(parked); },
      setWorkspaceShown: (shown) => { render(false, shown); },
    };
  }

  const streamSockets = (port: number) =>
    WebSocketMock.instances.filter((ws) => ws.url === `ws://127.0.0.1:${port}`);
  const liveStreamSocket = (port: number) => streamSockets(port).at(-1);

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    delete (document as unknown as { visibilityState?: unknown }).visibilityState;
  });

  it('parks a hidden panel: closes the stream and opens no replacement', async () => {
    const { setVisible } = await renderVisibilityPanel({
      surfaceType: 'browser', session: 'browser-session', stream: 4321,
    });

    const socket = liveStreamSocket(4321);
    expect(socket?.readyState).toBe(1);
    const before = streamSockets(4321).length;

    await act(async () => { setVisible(false); });
    await act(async () => { await vi.advanceTimersByTimeAsync(HIDDEN_PARK_DELAY_MS + 50); });

    // The live socket is torn down and nothing reconnects while hidden.
    expect(socket?.readyState).toBe(3);
    expect(streamSockets(4321).length).toBe(before);
  });

  it('parks a minimized (parked) panel even while the window stays in the foreground', async () => {
    const { setParked } = await renderVisibilityPanel({
      surfaceType: 'browser', session: 'browser-session', stream: 4321,
    });

    const socket = liveStreamSocket(4321);
    expect(socket?.readyState).toBe(1);
    const before = streamSockets(4321).length;

    // Minimize: the leaf stays mounted so the screencast canvas survives, but it is
    // showing nothing, so it must stop pulling frames.
    await act(async () => { setParked(true); });
    await act(async () => { await vi.advanceTimersByTimeAsync(HIDDEN_PARK_DELAY_MS + 50); });
    expect(socket?.readyState).toBe(3);
    expect(streamSockets(4321).length).toBe(before);

    // Reattach reconnects without the panel ever having unmounted.
    await act(async () => { setParked(false); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(streamSockets(4321).length).toBeGreaterThan(before);
    expect(liveStreamSocket(4321)?.readyState).toBe(1);
  });

  it('idles a screencast whose Workspace is hidden, and resumes it on return', async () => {
    const { setWorkspaceShown } = await renderVisibilityPanel({
      surfaceType: 'browser', session: 'browser-session', stream: 4321,
    });

    const socket = liveStreamSocket(4321);
    expect(socket?.readyState).toBe(1);
    const before = streamSockets(4321).length;

    // The Wall stays mounted and live; only its visibility changed.
    await act(async () => { setWorkspaceShown(false); });
    await act(async () => { await vi.advanceTimersByTimeAsync(HIDDEN_PARK_DELAY_MS + 50); });
    expect(socket?.readyState).toBe(3);
    expect(streamSockets(4321).length).toBe(before);

    await act(async () => { setWorkspaceShown(true); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(streamSockets(4321).length).toBeGreaterThan(before);
    expect(liveStreamSocket(4321)?.readyState).toBe(1);
  });

  it('parks a pane another leaf is zoomed over, never the zoomed one', async () => {
    const { setZoomed } = await renderVisibilityPanel({
      surfaceType: 'browser', session: 'browser-session', stream: 4321,
    });
    const socket = liveStreamSocket(4321);
    const before = streamSockets(4321).length;

    await act(async () => { setZoomed('ab-panel'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(HIDDEN_PARK_DELAY_MS + 50); });
    expect(socket?.readyState).toBe(1);

    await act(async () => { setZoomed('other-pane'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(HIDDEN_PARK_DELAY_MS + 50); });
    expect(socket?.readyState).toBe(3);
    expect(streamSockets(4321).length).toBe(before);

    await act(async () => { setZoomed(null); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(liveStreamSocket(4321)?.readyState).toBe(1);
  });

  it('parks a pane whose webview the host reports hidden', async () => {
    await renderVisibilityPanel({ surfaceType: 'browser', session: 'browser-session', stream: 4321 });
    const socket = liveStreamSocket(4321);
    try {
      await act(async () => { setHostShown(false); });
      await act(async () => { await vi.advanceTimersByTimeAsync(HIDDEN_PARK_DELAY_MS + 50); });
      expect(socket?.readyState).toBe(3);
    } finally {
      await act(async () => { setHostShown(true); });
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(liveStreamSocket(4321)?.readyState).toBe(1);
  });

  it('reconnects and repaints from the stream when it becomes visible again', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4, height: 4, close: vi.fn() })));

    const { setVisible } = await renderVisibilityPanel({
      surfaceType: 'browser', session: 'browser-session', stream: 4321,
    });

    await act(async () => { setVisible(false); });
    await act(async () => { await vi.advanceTimersByTimeAsync(HIDDEN_PARK_DELAY_MS + 50); });
    const parkedCount = streamSockets(4321).length;

    await act(async () => { setVisible(true); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    // A fresh socket to the same port replaces the parked one.
    expect(streamSockets(4321).length).toBeGreaterThan(parkedCount);
    const reconnected = liveStreamSocket(4321);
    expect(reconnected?.readyState).toBe(1);

    // The host's first frame over the reconnected socket paints.
    await act(async () => {
      reconnected?.emitMessage(encodeViewerFrame({ kind: 'provisional', jpeg: new Uint8Array([0xff, 0xd8, 1]) }).buffer);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(createImageBitmap).toHaveBeenCalledOnce();
  });

  it('reports ready a frame after its session\'s first frame is drawn', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4, height: 4, close: vi.fn() })));
    setDocumentHidden(false);
    const onReady = vi.fn();
    await act(async () => {
      root.render(
        <PaneWriteContext.Provider value={paneWriteFor(() => {})}>
          <WallActionsContext.Provider value={stubActions()}>
            <AgentBrowserPanel {...paneProps('ab-panel', { surfaceType: 'browser', session: 'browser-session', stream: 4321 })} onReady={onReady} />
          </WallActionsContext.Provider>
        </PaneWriteContext.Provider>,
      );
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(onReady).not.toHaveBeenCalled();
    for (const _ of [1, 2]) {
      await act(async () => {
        liveStreamSocket(4321)?.emitMessage(encodeViewerFrame({ kind: 'provisional', jpeg: new Uint8Array([0xff, 0xd8, 1]) }).buffer);
        await vi.advanceTimersByTimeAsync(50);
      });
    }
    expect(onReady).toHaveBeenCalledOnce();
  });

  it('hides the last frame of a browser that went, leaving the ended message alone', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4, height: 4, close: vi.fn() })));
    setDocumentHidden(false);
    await act(async () => {
      root.render(
        <PaneWriteContext.Provider value={paneWriteFor(() => {})}>
          <WallActionsContext.Provider value={stubActions()}>
            <AgentBrowserPanel {...paneProps('ab-panel', { surfaceType: 'browser', session: 'browser-session', stream: 4321 })} />
          </WallActionsContext.Provider>
        </PaneWriteContext.Provider>,
      );
    });
    await act(async () => {
      liveStreamSocket(4321)?.emitMessage(JSON.stringify({ type: 'status', connected: true, screencasting: true }));
      liveStreamSocket(4321)?.emitMessage(encodeViewerFrame({ kind: 'provisional', jpeg: new Uint8Array([0xff, 0xd8, 1]) }).buffer);
      await vi.advanceTimersByTimeAsync(50);
    });
    const canvas = container.querySelector('canvas')!;
    expect(canvas.classList.contains('hidden')).toBe(false);
    await act(async () => { liveStreamSocket(4321)?.emitMessage(JSON.stringify({ type: 'status', connected: false, screencasting: false })); });
    expect(container.textContent).toContain('The browser session ended');
    expect(canvas.classList.contains('hidden')).toBe(true);
  });

  it('does not park a popped-out panel while it is hidden', async () => {
    const { setVisible } = await renderVisibilityPanel({
      surfaceType: 'browser', renderMode: 'agent-browser-popout', session: 'browser-session', stream: 1111,
    });

    const socket = liveStreamSocket(1111);
    expect(socket?.readyState).toBe(1);

    await act(async () => { setVisible(false); });
    await act(async () => { await vi.advanceTimersByTimeAsync(HIDDEN_PARK_DELAY_MS + 50); });

    // Popped out is exempt: the stream observer that drives window-close
    // auto-revert must keep running.
    expect(socket?.readyState).toBe(1);
  });

  it('does not park when a hide is reversed within the delay', async () => {
    const { setVisible } = await renderVisibilityPanel({
      surfaceType: 'browser', session: 'browser-session', stream: 4321,
    });

    const socket = liveStreamSocket(4321);
    expect(socket?.readyState).toBe(1);

    await act(async () => { setVisible(false); });
    await act(async () => { await vi.advanceTimersByTimeAsync(HIDDEN_PARK_DELAY_MS / 2); });
    await act(async () => { setVisible(true); });
    await act(async () => { await vi.advanceTimersByTimeAsync(HIDDEN_PARK_DELAY_MS); });

    expect(socket?.readyState).toBe(1);
  });
});

describe('AgentBrowserPanel canvas input forwarding', () => {
  // The pane that `dor agent-browser open` creates is not the selected pane (the terminal
  // is), so the FIRST click on the browser surface must still reach the page —
  // it is the click that selects the pane. Mouse-down/up therefore gate on
  // passthrough mode alone, not full `interactive` (mode && selected).
  async function renderWithMode(
    mode: 'passthrough' | 'command',
    selectedId: string | null,
    workspaceActive = true,
  ): Promise<HTMLCanvasElement> {
    const props = paneProps('ab-panel', { surfaceType: 'browser', session: 'browser-session', stream: 4321 });
    await act(async () => {
      root.render(
        <StrictMode>
          <WorkspaceActiveContext.Provider value={workspaceActive}>
            <PaneWriteContext.Provider value={paneWriteFor(() => {})}>
              <WallActionsContext.Provider value={stubActions()}>
                <ModeContext.Provider value={mode}>
                  <SelectedIdContext.Provider value={selectedId}>
                    <AgentBrowserPanel {...props} />
                  </SelectedIdContext.Provider>
                </ModeContext.Provider>
              </WallActionsContext.Provider>
            </PaneWriteContext.Provider>
          </WorkspaceActiveContext.Provider>
        </StrictMode>,
      );
    });
    const canvas = container.querySelector('canvas') as HTMLCanvasElement;
    // jsdom has no layout — give the canvas a frame grid + box so toDevice maps.
    canvas.width = 1280;
    canvas.height = 720;
    canvas.getBoundingClientRect = () => ({ width: 1280, height: 720, left: 0, top: 0, right: 1280, bottom: 720, x: 0, y: 0, toJSON() {} }) as DOMRect;
    return canvas;
  }

  const sentMouseEvents = () => WebSocketMock.instances
    .flatMap((ws) => ws.sent)
    .filter((m) => m.includes('"type":"input_mouse"'));

  it('forwards a click to the page when in passthrough mode even if the pane is not selected', async () => {
    const canvas = await renderWithMode('passthrough', 'some-other-pane');
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 100, clientY: 50, button: 0 }));
      canvas.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 100, clientY: 50, button: 0 }));
    });
    const events = sentMouseEvents();
    expect(events.some((m) => m.includes('"eventType":"mousePressed"'))).toBe(true);
    expect(events.some((m) => m.includes('"eventType":"mouseReleased"'))).toBe(true);
  });

  it('does not forward canvas clicks in command mode', async () => {
    const canvas = await renderWithMode('command', null);
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 100, clientY: 50, button: 0 }));
      canvas.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 100, clientY: 50, button: 0 }));
    });
    expect(sentMouseEvents()).toHaveLength(0);
  });

  const sentKeyEvents = () => WebSocketMock.instances
    .flatMap((ws) => ws.sent)
    .filter((m) => m.includes('"type":"input_keyboard"'));

  const sentMouse = () => sentMouseEvents().map((m) => JSON.parse(m) as Record<string, unknown>);

  // A terminal's xterm takes hover and wheel wherever the pointer is; an
  // unselected browser pane must too, in either mode.
  it.each(['passthrough', 'command'] as const)('forwards hover and wheel over an unselected pane in %s mode', async (mode) => {
    const canvas = await renderWithMode(mode, 'some-other-pane');
    const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 200, clientY: 100, deltaX: 3, deltaY: 40 });
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 50 }));
      canvas.dispatchEvent(wheel);
    });
    expect(sentMouse()).toEqual([
      expect.objectContaining({ eventType: 'mouseMoved', x: 100, y: 50, button: 'none', buttons: 0 }),
      expect.objectContaining({ eventType: 'mouseWheel', x: 200, y: 100, deltaX: 3, deltaY: 40 }),
    ]);
    expect(wheel.defaultPrevented).toBe(true);
  });

  it('scales a wheel delta as it scales the pointer, on a screencast drawn smaller than its viewport', async () => {
    const canvas = await renderWithMode('passthrough', 'ab-panel');
    canvas.getBoundingClientRect = () => ({ width: 640, height: 360, left: 0, top: 0, right: 640, bottom: 360, x: 0, y: 0, toJSON() {} }) as DOMRect;
    await act(async () => {
      canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 100, clientY: 50, deltaX: 3, deltaY: 40 }));
    });
    expect(sentMouse()).toEqual([expect.objectContaining({ eventType: 'mouseWheel', x: 200, y: 100, deltaX: 6, deltaY: 80 })]);
  });

  it('sends no keys to an unselected pane in passthrough', async () => {
    const canvas = await renderWithMode('passthrough', 'some-other-pane');
    await act(async () => {
      canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true, cancelable: true }));
    });
    expect(sentKeyEvents()).toHaveLength(0);
  });

  it('ends the page\'s hover when the pointer leaves the canvas, once', async () => {
    const canvas = await renderWithMode('command', null);
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 50 }));
      canvas.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
      canvas.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
    });
    expect(sentMouse().map((m) => [m.eventType, m.x, m.y])).toEqual([['mouseMoved', 100, 50], ['mouseMoved', -1, -1]]);
  });

  it('sends nothing for a Back or Forward thumb button', async () => {
    const canvas = await renderWithMode('passthrough', 'ab-panel');
    await act(async () => {
      for (const button of [3, 4]) {
        canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 100, clientY: 50, button }));
        canvas.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 100, clientY: 50, button }));
      }
    });
    expect(sentMouseEvents()).toHaveLength(0);
  });

  it('keeps a selection drag paired when WebKit reports zero buttons from the press onward', async () => {
    const canvas = await renderWithMode('passthrough', 'ab-panel');
    await act(async () => {
      for (const type of ['mousedown', 'mousemove', 'mouseup']) {
        canvas.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: type === 'mousedown' ? 100 : 190, clientY: 50, button: 0, buttons: 0 }));
      }
    });
    expect(sentMouse().map(m => [m.eventType, m.button, m.buttons])).toEqual([
      ['mousePressed', 'left', 1], ['mouseMoved', 'left', 1], ['mouseReleased', 'left', 0],
    ]);
  });

  it('catches up a release made off the canvas before ending the hover', async () => {
    const canvas = await renderWithMode('passthrough', 'ab-panel');
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 100, clientY: 50, button: 0, buttons: 1 }));
      canvas.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 110, clientY: 50, buttons: 0 }));
      canvas.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, buttons: 0, relatedTarget: document.body }));
    });
    expect(sentMouse().map((m) => [m.eventType, m.buttons])).toEqual([['mousePressed', 1], ['mouseMoved', 0], ['mouseMoved', 0]]);
    expect(sentMouse().at(-1)).toEqual(expect.objectContaining({ x: -1, y: -1 }));
  });

  it('ends the page\'s drag, then its hover, when the press is released off the canvas', async () => {
    const canvas = await renderWithMode('passthrough', 'ab-panel');
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 100, clientY: 50, button: 0, buttons: 1 }));
      canvas.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, buttons: 1, relatedTarget: document.body }));
      document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 1400, clientY: 50, button: 0 }));
    });
    expect(sentMouse().map((m) => [m.eventType, m.x, m.y, m.buttons])).toEqual([
      ['mousePressed', 100, 50, 1], ['mouseReleased', 1400, 50, 0], ['mouseMoved', -1, -1, 0],
    ]);
  });

  it('sends no release for a press it never forwarded', async () => {
    const canvas = await renderWithMode('command', null);
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 100, clientY: 50, button: 0 }));
    });
    await renderWithMode('passthrough', 'ab-panel');
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 100, clientY: 50, button: 0 }));
    });
    expect(sentMouseEvents()).toHaveLength(0);
  });

  it('keeps its own drag through a leave, and skips the moves of a drag that began elsewhere', async () => {
    const canvas = await renderWithMode('passthrough', 'ab-panel');
    await act(async () => {
      // Another pane's drag passing over: a button down this canvas never saw pressed.
      canvas.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 10, clientY: 10, buttons: 1 }));
      canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 100, clientY: 50, button: 0, buttons: 1 }));
      canvas.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, buttons: 1, relatedTarget: document.body }));
    });
    expect(sentMouse().map((m) => m.eventType)).toEqual(['mousePressed']);
  });

  // The window key forwarder is a capture-phase listener that preventDefaults
  // what it takes, so a Workspace left in passthrough on a browser pane would go
  // on eating every keystroke while hidden (docs/specs/layout.md → "Workspaces").
  it('leaves keys to a focused menu outside the pane', async () => {
    await renderWithMode('passthrough', 'ab-panel');
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    const item = document.createElement('button');
    item.setAttribute('role', 'menuitem');
    menu.appendChild(item);
    document.body.appendChild(menu);
    try {
      const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      await act(async () => { item.dispatchEvent(enter); });
      expect(enter.defaultPrevented).toBe(false);
      expect(sentKeyEvents()).toHaveLength(0);
    } finally {
      menu.remove();
    }
  });

  it('stops forwarding window keys once its Workspace is hidden, and resumes on return', async () => {
    await renderWithMode('passthrough', 'ab-panel');
    const press = async () => {
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true }));
      });
    };

    await press();
    expect(sentKeyEvents().length).toBeGreaterThan(0);

    await renderWithMode('passthrough', 'ab-panel', false);
    const whileHidden = sentKeyEvents().length;
    const swallowed = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true });
    await act(async () => { window.dispatchEvent(swallowed); });
    expect(sentKeyEvents().length).toBe(whileHidden);
    expect(swallowed.defaultPrevented).toBe(false);

    await renderWithMode('passthrough', 'ab-panel', true);
    await press();
    expect(sentKeyEvents().length).toBeGreaterThan(whileHidden);
  });

  it('still forwards a Cmd+A the Wall cancelled only to stop a native select-all', async () => {
    const host = installBrowserHost();
    await renderWithMode('passthrough', 'ab-panel');
    // As the Wall's earlier capture listener leaves it.
    const selectAll = new KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true });
    selectAll.preventDefault();
    await act(async () => { window.dispatchEvent(selectAll); });
    expect(host.requests('edit')).toEqual([expect.objectContaining({ edit: 'selectAll' })]);
  });

  it('sends a Mac Cmd chord with its editor command', async () => {
    await renderWithMode('passthrough', 'ab-panel');
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', code: 'ArrowLeft', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    });
    expect(JSON.parse(sentKeyEvents().at(-1)!)).toMatchObject({ eventType: 'keyDown', key: 'ArrowLeft', commands: ['moveToBeginningOfLineAndModifySelection'] });
  });
});

describe('AgentBrowserPanel tabs', () => {
  // The chip/× use plain onClick. In the real app a click on an unselected
  // browser pane used to be lost because selecting the pane moved its DOM
  // mid-press; under Lath the leaf div is never re-parented, so the node stays put
  // and the click survives. jsdom doesn't move the DOM, so a dispatched click here
  // just exercises the wiring into the Surface's tab actions.
  const TWO_TABS = [
    { tabId: 't1', title: 'Dormouse', url: 'https://dormouse.sh/', active: true },
    { tabId: 't2', title: 'GitHub', url: 'https://github.com/diffplug/dormouse', active: false },
  ];

  async function renderWithTabs(
    tabs: object[] = TWO_TABS,
    { answers = {}, params = {} }: { answers?: Parameters<typeof installBrowserHost>[0]; params?: Partial<TestPanelParams> & Record<string, unknown> } = {},
  ): Promise<ReturnType<typeof installBrowserHost>> {
    const host = installBrowserHost(answers);
    await renderPanel(paneProps('ab-panel', { surfaceType: 'browser', session: 'browser-session', stream: 4321, ...params }), undefined, true);
    await act(async () => {
      WebSocketMock.instances.at(-1)!.emitMessage(JSON.stringify({ type: 'tabs', tabs }));
    });
    return host;
  }

  const chipFor = (tabId: string) => container.querySelector(`[data-tab-id="${tabId}"]`) as HTMLElement;
  const tabRequests = (host: ReturnType<typeof installBrowserHost>) => host.requests('tab').map((request) => {
    const { provider: _provider, binding: _binding, op: _op, ...rest } = request;
    return rest;
  });
  const sentKeys = () => WebSocketMock.instances.flatMap((ws) => ws.sent).filter((m) => m.includes('"type":"input_keyboard"'));
  const chord = async (init: KeyboardEventInit) => {
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
      window.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, cancelable: true, ...init }));
    });
  };

  it('shows no strip for a lone tab', async () => {
    await renderWithTabs([TWO_TABS[0]]);
    expect(container.querySelector('[data-tab-strip]')).toBeNull();
  });

  it('switches to an inactive tab on chip click, showing it before the stream does', async () => {
    const host = await renderWithTabs();
    await act(async () => {
      chipFor('t2').dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
    });
    expect(tabRequests(host)).toEqual([{ action: 'select', tabId: 't2' }]);
    expect(getAgentBrowserScreenController('ab-panel')?.chrome().url).toBe('https://github.com/diffplug/dormouse');
    // The stream's word on the switch keeps the title the strip already shows.
    await act(async () => {
      WebSocketMock.instances.at(-1)!.emitMessage(JSON.stringify({ type: 'url', url: 'https://github.com/diffplug/dormouse' }));
    });
    expect(chipFor('t2').textContent).toContain('GitHub');
  });

  it('puts the tab shown back when the host refuses the select', async () => {
    await renderWithTabs(TWO_TABS, { answers: { tab: () => ({ ok: false, error: 'tab is gone' }) } });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await act(async () => {
      chipFor('t2').dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
    });
    expect(getAgentBrowserScreenController('ab-panel')?.chrome().url).toBe('https://dormouse.sh/');
  });

  it('closes a tab on its × or a middle click, the active tab\'s × always shown', async () => {
    const host = await renderWithTabs();
    const closeOf = (tabId: string) => chipFor(tabId).querySelector('button[aria-label="Close tab"]') as HTMLButtonElement;
    expect(closeOf('t1').className).not.toContain('opacity-0');
    expect(closeOf('t2').className).toContain('opacity-0 group-hover:opacity-100');
    await act(async () => {
      closeOf('t2').dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
      // A right click is an auxclick too.
      chipFor('t1').dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 2 }));
      chipFor('t1').dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }));
    });
    expect(tabRequests(host)).toEqual([{ action: 'close', tabId: 't2' }, { action: 'close', tabId: 't1' }]);
  });

  it('opens a new tab on a double-click of the strip\'s own space, never of a tab', async () => {
    const host = await renderWithTabs();
    await act(async () => {
      chipFor('t2').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(tabRequests(host)).toEqual([]);
    await act(async () => {
      container.querySelector('[data-tab-strip]')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(tabRequests(host)).toEqual([{ action: 'new' }]);
  });

  it('drags no tab, as neither CLI can move one', async () => {
    const host = await renderWithTabs();
    expect(getAgentBrowserScreenController('ab-panel')?.tabs?.move).toBeUndefined();
    await act(async () => {
      for (const [type, clientX] of [['pointerdown', 10], ['pointermove', 200], ['pointerup', 200]] as const) {
        chipFor('t1').dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX }));
      }
    });
    expect(tabRequests(host)).toEqual([]);
  });

  it('opens a new tab from the strip\'s trailing +', async () => {
    const host = await renderWithTabs();
    await act(async () => {
      container.querySelector<HTMLElement>('[data-tab-strip] [aria-label="New tab"]')!.click();
    });
    expect(tabRequests(host)).toEqual([{ action: 'new' }]);
  });

  it('runs the tab chords itself, sending neither their keydown nor their keyup to the page', async () => {
    const host = await renderWithTabs();
    await chord({ key: 't', code: 'KeyT', metaKey: true });
    await chord({ key: 'Tab', code: 'Tab', ctrlKey: true });
    await chord({ key: '1', code: 'Digit1', metaKey: true });
    await chord({ key: 'w', code: 'KeyW', metaKey: true });
    expect(tabRequests(host)).toEqual([
      { action: 'new' },
      { action: 'select', tabId: 't2' },
      { action: 'select', tabId: 't1' },
      { action: 'close', tabId: 't1' },
    ]);
    expect(sentKeys()).toEqual([]);
    // The page still gets its own keys, even after a chord whose keyup macOS
    // never sent, as it sends none for a key released under ⌘.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', code: 'KeyT', metaKey: true, bubbles: true, cancelable: true }));
    });
    await chord({ key: 't', code: 'KeyT' });
    expect(sentKeys().map((m) => JSON.parse(m).eventType)).toEqual(['keyDown', 'keyUp']);
  });

  it('leaves the macOS app menu\'s chords uncancelled for the menu, sending the page nothing', async () => {
    await renderWithTabs();
    // Reopen Closed and Quit, from the window's fallback and from the pane holding the keyboard.
    for (const chord of [{ key: 'T', code: 'KeyT', shiftKey: true }, { key: 'q', code: 'KeyQ' }]) {
      for (const target of [window, document.activeElement!]) {
        const init = { ...chord, metaKey: true, bubbles: true, cancelable: true };
        const down = new KeyboardEvent('keydown', init);
        const up = new KeyboardEvent('keyup', init);
        await act(async () => { target.dispatchEvent(down); target.dispatchEvent(up); });
        expect(down.defaultPrevented).toBe(false);
      }
    }
    expect(container.contains(document.activeElement)).toBe(true);
    expect(sentKeys()).toEqual([]);
  });

  it('sends ⌘B to the page unless a pinned sidebar has the menu item to take it', async () => {
    resetWorkspaces();
    await renderWithTabs();
    const press = async () => {
      const init = { key: 'b', code: 'KeyB', metaKey: true, bubbles: true, cancelable: true };
      const down = new KeyboardEvent('keydown', init);
      await act(async () => {
        window.dispatchEvent(down);
        window.dispatchEvent(new KeyboardEvent('keyup', init));
      });
      return down.defaultPrevented;
    };
    // No menu item (VS Code), then the menu item with no sidebar pinned: bold for the page.
    expect(await press()).toBe(true);
    declareSidebarMenuChord();
    expect(await press()).toBe(true);
    expect(sentKeys().map((m) => JSON.parse(m).eventType)).toEqual(['keyDown', 'keyUp', 'keyDown', 'keyUp']);
    // A pinned sidebar behind the menu item: the menu's.
    createWorkspace({ id: 'workspace:2', name: 'docs', activate: false });
    pinSidebar(getWorkspacesSnapshot().workspaces[0].id);
    expect(getWorkspacesSnapshot().sidebar).toBeTruthy();
    expect(await press()).toBe(false);
    expect(sentKeys()).toHaveLength(4);
    resetWorkspaces();
  });

  it('records a tab closed from its strip for Reopen', async () => {
    await renderWithTabs();
    await act(async () => {
      (chipFor('t2').querySelector('button[aria-label="Close tab"]') as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
    });
    expect(_reopenRecordsForTesting()).toEqual([{ kind: 'tab', closedAt: expect.any(Number), surfaceId: 'ab-panel', url: 'https://github.com/diffplug/dormouse' }]);
  });

  it('closes no tab when one is left, and still keeps the chord from the page', async () => {
    const host = await renderWithTabs([TWO_TABS[0]]);
    await chord({ key: 'w', code: 'KeyW', metaKey: true });
    expect(tabRequests(host)).toEqual([]);
    expect(sentKeys()).toEqual([]);
  });

  it('opens a new tab into the URL editor, driving it only once the host has it', async () => {
    let opened!: () => void;
    const host = await renderWithTabs(TWO_TABS, { answers: { tab: () => new Promise((resolve) => { opened = () => resolve({ ok: true }); }) } });
    const screen = getAgentBrowserScreenController('ab-panel')!;
    screen.urlEditor = vi.fn();
    await chord({ key: 't', code: 'KeyT', metaKey: true });
    expect(screen.urlEditor).toHaveBeenCalledOnce();
    await act(async () => {
      screen.chromeActions.navigate('https://example.com/');
      screen.chromeActions.reload();
    });
    expect(host.requests('navigate')).toEqual([]);
    expect(host.requests('history')).toEqual([]);
    await act(async () => { opened(); });
    expect(host.requests('navigate')).toEqual([expect.objectContaining({ url: 'https://example.com/' })]);
    expect(host.requests('history')).toEqual([expect.objectContaining({ dir: 'reload' })]);
  });

  it('sends no keyup for a key whose keydown the pane took itself', async () => {
    await renderWithTabs();
    await chord({ key: 'a', code: 'KeyA', metaKey: true });
    await chord({ key: 'v', code: 'KeyV', metaKey: true });
    expect(sentKeys()).toEqual([]);
  });

  it('leaves the keyboard with a text field, such as its header\'s URL editor, as it enters passthrough', async () => {
    const editor = document.createElement('input');
    document.body.appendChild(editor);
    try {
      editor.focus();
      await renderWithTabs();
      expect(document.activeElement).toBe(editor);
    } finally {
      editor.remove();
    }
  });

  it('takes the keyboard from another pane\'s terminal as it enters passthrough', async () => {
    const terminal = document.createElement('textarea');
    terminal.className = 'xterm-helper-textarea';
    document.body.appendChild(terminal);
    try {
      terminal.focus();
      await renderWithTabs();
      expect(document.activeElement).not.toBe(terminal);
    } finally {
      terminal.remove();
    }
  });

  // A context closing hands the keyboard back through `focusSession` (issue #2098).
  it('takes and gives up the keyboard when the Wall moves focus', async () => {
    await renderWithTabs();
    (document.activeElement as HTMLElement).blur();
    act(() => focusSession('ab-panel', true));
    expect(container.contains(document.activeElement)).toBe(true);
    act(() => focusSession('ab-panel', false));
    expect(document.activeElement).toBe(document.body);
  });

  it('gives a Tool\'s page its tab chords, and offers no new tab', async () => {
    const host = await renderWithTabs(TWO_TABS, { params: { surfaceType: 'tool', toolName: 'viewer', command: 'view x', toolKey: ['viewer', 'x'] } });
    expect(getAgentBrowserScreenController('ab-panel')?.tabs?.open).toBeUndefined();
    expect(container.querySelector('[aria-label="New tab"]')).toBeNull();
    await chord({ key: 't', code: 'KeyT', metaKey: true });
    expect(tabRequests(host)).toEqual([]);
    expect(sentKeys().length).toBe(2);
    await act(async () => {
      container.querySelector('[data-tab-strip]')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(tabRequests(host)).toEqual([]);
    await act(async () => {
      chipFor('t2').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
    });
    const duplicate = document.querySelector<HTMLElement>('[data-tab-menu-item="duplicate"]')!;
    expect(duplicate.getAttribute('aria-description')).toBe('A Tool\'s page opens no new tab');
    await act(async () => duplicate.click());
    expect(tabRequests(host)).toEqual([]);
  });

  describe('menu', () => {
    const choose = async (tabId: string, item: string) => {
      await act(async () => {
        chipFor(tabId).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
      });
      await act(async () => document.querySelector<HTMLElement>(`[data-tab-menu-item="${item}"]`)!.click());
    };
    const driven = (host: ReturnType<typeof installBrowserHost>) => host.browser.mock.calls
      .map(([request]) => request.op === 'tab' ? `${request.action} ${request.action === 'new' ? request.url : request.tabId}` : request.op === 'history' ? request.dir : null)
      .filter(Boolean);

    it('reloads a background tab by selecting it first, as neither CLI reloads another, and the active one in place', async () => {
      const host = await renderWithTabs();
      await choose('t2', 'reload');
      expect(driven(host)).toEqual(['select t2', 'reload']);
      // A key typed in the menu is the menu's, never the page's.
      await act(async () => {
        chipFor('t2').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
      });
      await act(async () => {
        document.querySelector('[data-tab-menu-item="reload"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', code: 'KeyX', bubbles: true }));
      });
      expect(sentKeys()).toEqual([]);
      await act(async () => document.querySelector<HTMLElement>('[data-tab-menu-item="reload"]')!.click());
      expect(driven(host)).toEqual(['select t2', 'reload', 'reload']);
    });

    it('reloads nothing when the host refuses the select', async () => {
      const host = await renderWithTabs(TWO_TABS, { answers: { tab: () => ({ ok: false, error: 'tab is gone' }) } });
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      await choose('t2', 'reload');
      expect(driven(host)).toEqual(['select t2']);
    });

    it('duplicates a tab as a new tab at its URL, and closes the others right to left', async () => {
      const host = await renderWithTabs([...TWO_TABS, { tabId: 't3', title: 'Docs', url: 'https://dormouse.sh/docs', active: false }]);
      await choose('t2', 'duplicate');
      await choose('t2', 'close-others');
      expect(driven(host)).toEqual(['new https://github.com/diffplug/dormouse', 'close t3', 'close t1']);
    });
  });
});

describe('the render modes a tool is offered (regression: PR #493 review)', () => {
  // The second of the two screen-registration sites (the other is
  // `IframePanel`): a tool declaring `render: agent-browser-screencast` mounts this panel,
  // so the gate has to be here too. Why it exists is at the gate itself, in
  // `agent-browser-surface-controller.ts`. The host can do everything, so a
  // refusal is the tool rule and not a missing capability.
  function withCapableHost() {
    return installBrowserHost({ launch: async () => ({ ok: true, stream: 1 }) });
  }

  it('offers every mode on a plain browser surface', async () => {
    withCapableHost();
    await renderPanel(paneProps('ab-plain', { surfaceType: 'browser', session: 's', renderMode: 'agent-browser-screencast' }));
    expect(getAgentBrowserScreenController('ab-plain')?.renderModes)
      .toEqual(['agent-browser-screencast', 'agent-browser-popout', 'playwright-screencast', 'playwright-popout', 'iframe']);
  });

  it('offers a tool only its declarable renders, and refuses the rest', async () => {
    const host = withCapableHost();
    const onSwapRenderMode = vi.fn();
    await act(async () => {
      root.render(
        <PaneWriteContext.Provider value={paneWriteFor(() => {})}>
          <WallActionsContext.Provider value={stubActions({ onSwapRenderMode })}>
            <AgentBrowserPanel {...paneProps('ab-tool', { surfaceType: 'tool', session: 's', renderMode: 'agent-browser-screencast' })} />
          </WallActionsContext.Provider>
        </PaneWriteContext.Provider>,
      );
    });
    const controller = getAgentBrowserScreenController('ab-tool')!;
    expect(controller.renderModes).toEqual(['agent-browser-screencast', 'playwright-screencast', 'iframe']);

    // The popout relaunches in-controller, never reaching the Wall's guard.
    await act(async () => { controller.actions.setRenderMode?.('agent-browser-popout'); });
    expect(host.requests('launch')).toEqual([]);
    expect(onSwapRenderMode).not.toHaveBeenCalled();

    await act(async () => { controller.actions.setRenderMode?.('iframe'); });
    expect(onSwapRenderMode).toHaveBeenCalledExactlyOnceWith('ab-tool', 'iframe');
  });
});
