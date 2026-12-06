/**
 * The in-window fan-out: one question to every webview of this window, settled
 * as soon as they have all answered. The cross-window tier is `peer-link`'s; the
 * Burrow service that asks is `burrow`'s. Both are stubbed here so what is
 * left is the accounting — who has answered, and what a late or duplicate answer
 * does to a snapshot that was already handed to the phone.
 */


import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ASK_BUDGET_MS } from '../../lib/src/host/remote/service-protocol';

import type { ExtensionMessage, WebviewMessage } from '../src/message-types';
import type { AlertCommand } from '../../lib/src/host/alert-protocol';
import type { PeerLinkDeps } from '../src/peer-link';
import type { BurrowDeps } from '../src/burrow';
import type { WebviewChannel } from '../src/webview-messaging';
import { openSequence, serveSequence, stateSequence } from '@dor-tools/api/osc';
import { toolMessageBody as body } from '../../lib/src/lib/tool-message-test-utils';
import { removeDir, tempStorageDir } from './helpers';

/** What `message-router.ts` hands the two modules it configures at load. */
const wiring = vi.hoisted(() => ({
  peer: null as PeerLinkDeps | null,
  burrow: null as BurrowDeps | null,
  /** Every `notifyDirectoryChanged()` the router made. */
  invalidations: 0,
  /** Every due push the router's alert host sent. */
  pushes: [] as Array<[string, string]>,
}));

const iframeProxy = vi.hoisted(() => ({
  create: vi.fn(async (..._args: unknown[]) => ({ ok: true, url: 'http://127.0.0.1:1/' })),
  release: vi.fn(),
}));
vi.mock('../src/iframe-proxy-host', () => ({
  createIframeProxyUrl: iframeProxy.create,
  releaseIframeProxyLease: iframeProxy.release,
}));

/** What the router hands VS Code's external opener. */
const opened = vi.hoisted(() => [] as string[]);
/** VS Code's clipboard: what it was handed, and whether the next write fails. */
const vsClipboard = vi.hoisted(() => ({ written: [] as string[], fail: false }));
vi.mock('vscode', async (importOriginal) => {
  const stub = await importOriginal<typeof import('./vscode-stub')>();
  return {
    ...stub,
    Uri: { ...stub.Uri, parse: (value: string) => ({ value }) },
    env: {
      openExternal: async (uri: { value: string }) => { opened.push(uri.value); return true; },
      clipboard: {
        writeText: async (text: string) => {
          if (vsClipboard.fail) throw new Error('clipboard unavailable');
          vsClipboard.written.push(text);
        },
      },
    },
  };
});

vi.mock('../src/peer-link', () => ({
  configurePeerLink: (deps: PeerLinkDeps) => {
    wiring.peer = deps;
  },
  remoteNotifyPeerChange: () => {},
}));

/** The pty host, as far as a disposal is concerned. */
const ptys = vi.hoisted(() => ({
  callbacks: null as { onData(id: string, data: string): void; onToolMessage(id: string, body: string): void; onExit(id: string, code: number): void } | null,
  /** The router's handler for `dor` control requests, and what it answered. */
  dorControl: null as ((request: { requestId: string; method: string; surfaceId?: string; params?: unknown }) => void) | null,
  dorAnswers: [] as unknown[],
  cwd: null as string | null,
  sendInput: vi.fn<(...args: unknown[]) => Promise<void>>(),
  cancelSendInput: vi.fn(),
  buffered: new Map<string, { alive: boolean }>(),
  /** The options each PTY was last spawned with. */
  spawned: new Map<string, Record<string, unknown> | undefined>(),
  /** What the pty host retains for each PTY. */
  scrollback: new Map<string, string>(),
  /** `'write'`, `'kill <id>'` and `'resize <id>'`, in the order they happened. */
  order: [] as string[],
  /** Called on each PTY write, as the pty host receives it. */
  onWrite: null as ((id: string, data: string) => void) | null,
  /** What the router told the flow control, in order. */
  flow: [] as string[],
  /** Each PTY's process tree's listening ports, as the pty host scans them. */
  ports: {} as Record<string, unknown[]>,
  /** What the router takes the live run's key out of each read with. */
  redact: null as ((id: string, data: string) => string) | null,
}));

vi.mock('../src/pty-manager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/pty-manager')>()),
  addCallbacks: (callbacks: NonNullable<typeof ptys.callbacks>) => {
    ptys.callbacks = callbacks;
    return () => {};
  },
  spawn: (id: string, options?: Record<string, unknown>) => {
    ptys.buffered.set(id, { alive: true });
    ptys.spawned.set(id, options);
  },
  onDorControlRequest: (handler: NonNullable<typeof ptys.dorControl>) => { ptys.dorControl = handler; },
  respondDorControl: (answer: unknown) => void ptys.dorAnswers.push(answer),
  getBufferedPtys: () => new Map(ptys.buffered),
  getPtyStatus: (id: string) => ptys.buffered.get(id),
  setOutputRedactor: (redact: NonNullable<typeof ptys.redact>) => { ptys.redact = redact; },
  getScrollback: (id: string) => ptys.scrollback.get(id) ?? null,
  ptyIds: () => ptys.buffered.keys(),
  sendInput: ptys.sendInput,
  cancelSendInput: ptys.cancelSendInput,
  getCwds: async (ids: string[]) => Object.fromEntries(ids.map((id) => [id, ptys.cwd])),
  getOpenPortsMany: async (ids: string[]) => Object.fromEntries(ids.flatMap((id) => (ptys.ports[id] ? [[id, ptys.ports[id]]] : []))),
  kill: (id: string) => {
    ptys.order.push(`kill ${id}`);
    ptys.buffered.delete(id);
  },
  write: (id: string, data: string) => ptys.onWrite?.(id, data),
  resize: (id: string) => void ptys.order.push(`resize ${id}`),
  sentOutput: (id: string, chars: number) => void ptys.flow.push(`sent ${id} ${chars}`),
  acknowledgeOutput: (id: string, chars: unknown) => void ptys.flow.push(`ack ${id} ${String(chars)}`),
  resetOutputFlow: (ids: readonly string[]) => void ptys.flow.push(`reset ${ids.join(',')}`),
}));

vi.mock('../src/burrow', () => ({
  burrowAllowedNetworks: async () => ['100.64.0.0/10'],
  burrowNetworkAllowed: async () => true,
  configureBurrow: (deps: BurrowDeps) => {
    wiring.burrow = deps;
  },
  deliverCommandResult: () => {},
  deliverUiEvent: () => {},
  dropForwardedCommands: () => {},
  greetPeerWindow: () => {},
  handleForwardedCommand: () => {},
  handleForwardedPush: () => {},
  handleBurrowCommand: () => {},
  pushAlert: (sessionId: string, title: string) => void wiring.pushes.push([sessionId, title]),
  notifyDirectoryChanged: () => {
    wiring.invalidations += 1;
  },
}));

type RouterModule = typeof import('../src/message-router');

/** A terminal report asking for the human, as `OSC 9` carries it. */
const REPORT = '\x1b]9;needs input\x07';

/** One webview: what it was sent, and a way to make it say something back. */
function fakeWebview() {
  const posted: ExtensionMessage[] = [];
  let receive: (message: WebviewMessage) => void = () => {};
  const channel: WebviewChannel = {
    post: (message) => {
      posted.push(message);
      return Promise.resolve(true) as never;
    },
    onDidReceiveMessage: ((listener: (message: WebviewMessage) => void) => {
      receive = listener;
      return { dispose: () => {} };
    }) as never,
  };
  return {
    channel,
    posted,
    send: (message: WebviewMessage) => receive(message),
    /** The id of the fan-out this webview was last asked to answer. */
    lastAskId(): string {
      const ask = [...posted].reverse().find((message) => message.type === 'peer:ask');
      if (!ask) throw new Error('this webview was never asked anything');
      return (ask as { requestId: string }).requestId;
    },
  };
}

let router: RouterModule;

/** One alert verb, as every adapter's shared client sends it. */
function alert(webview: ReturnType<typeof fakeWebview>, command: AlertCommand): void {
  webview.send({ type: 'alert:command', command });
}

beforeEach(async () => {
  vi.resetModules();
  wiring.peer = null;
  wiring.burrow = null;
  wiring.invalidations = 0;
  wiring.pushes = [];
  ptys.cwd = null;
  ptys.buffered.clear();
  ptys.scrollback.clear();
  ptys.order = [];
  ptys.onWrite = null;
  ptys.flow = [];
  ptys.ports = {};
  router = (await import('../src/message-router')) as RouterModule;
});

afterEach(() => {
  vi.clearAllMocks();
});

it('answers a voice command under its request id, null where the window has no managed voice', async () => {
  const webview = fakeWebview();
  const disposable = router.attachRouter(webview.channel, {});
  try {
    webview.send({ type: 'voice:command', payload: { op: 'status' }, requestId: 'req-7' });
    await vi.waitFor(() => expect(webview.posted).toContainEqual({ type: 'voice:result', requestId: 'req-7', result: null }));
  } finally { disposable.dispose(); }
});

it('answers send only after the PTY receipt and preserves delivery failures', async () => {
  const webview = fakeWebview();
  const disposable = router.attachRouter(webview.channel, {});
  try {
    let delivered!: () => void;
    ptys.sendInput.mockImplementationOnce(() => new Promise(resolve => { delivered = resolve; }));
    const events = [{ kind: 'text' as const, data: 'hello' }];
    webview.send({ type: 'pty:sendInput', id: 'pty-1', events, inputId: 'batch-1', requestId: 'req-1' });
    expect(ptys.sendInput).toHaveBeenCalledWith('pty-1', events, 'batch-1');
    expect(webview.posted.some(message => message.type === 'pty:inputDone')).toBe(false);
    delivered();
    await vi.waitFor(() => expect(webview.posted).toContainEqual({ type: 'pty:inputDone', requestId: 'req-1', delivered: true }));
    ptys.sendInput.mockRejectedValueOnce(new Error('partial delivery'));
    webview.send({ type: 'pty:sendInput', id: 'pty-1', events, inputId: 'batch-2', requestId: 'req-2' });
    await vi.waitFor(() => expect(webview.posted).toContainEqual({ type: 'pty:inputDone', requestId: 'req-2', error: 'partial delivery' }));
    webview.send({ type: 'pty:cancelInput', id: 'pty-1', inputId: 'batch-2' });
    expect(ptys.cancelSendInput).toHaveBeenCalledWith('pty-1', 'batch-2');
  } finally { disposable.dispose(); }
});

it('answers a batched cwd probe under its request id', async () => {
  ptys.cwd = '/repo';
  const webview = fakeWebview();
  const disposable = router.attachRouter(webview.channel, {});
  try {
    webview.send({ type: 'pty:getCwds', ids: ['pty-1', 'pty-2'], requestId: 'req-3' });
    await vi.waitFor(() => expect(webview.posted).toContainEqual({
      type: 'pty:cwds', cwds: { 'pty-1': '/repo', 'pty-2': '/repo' }, requestId: 'req-3',
    }));
  } finally { disposable.dispose(); }
});


/** The `tool:result` the router posted to `webview` for `requestId`. */
function answered(webview: ReturnType<typeof fakeWebview>, requestId: string) {
  return vi.waitFor(() => {
    const result = webview.posted.find((message) => message.type === 'tool:result' && message.requestId === requestId);
    if (!result) throw new Error('not answered yet');
    return (result as { result: unknown }).result;
  });
}

/** A launch `webview` mints for its PTY `id`, its run started, and its key
 *  redeemed as `dor __tool-key` does, once. */
async function liveKey(webview: ReturnType<typeof fakeWebview>, id: string): Promise<string> {
  webview.send({ type: 'tool:control', request: { op: 'launch', id }, requestId: `mint-${id}` });
  const { launch } = await answered(webview, `mint-${id}`) as { launch: string };
  ptys.callbacks!.onData(id, '\x1b]633;C\x07');
  const redeem = (requestId: string) => {
    ptys.dorControl!({ requestId, method: 'tool.redeem', surfaceId: id, params: { launch } });
    return ptys.dorAnswers.find((answer) => (answer as { requestId: string }).requestId === requestId) as { ok: boolean; result?: { key: string } };
  };
  const { result } = redeem(`redeem-${id}`);
  expect(redeem(`again-${id}`)).toMatchObject({ ok: false });
  return result!.key;
}

it('reports rejected aux terminal creation as an exited terminal', () => {
  const webview = fakeWebview();
  const disposable = router.attachRouter(webview.channel, {});
  try {
    webview.send({ type: 'pty:spawn', id: 'rejected-aux', options: { aux: { parentId: 'unowned-parent' } } });
    expect(webview.posted).toContainEqual({ type: 'pty:exit', id: 'rejected-aux', exitCode: 1 });
  } finally { disposable.dispose(); }
});

// The Tool stores are the owning renderer's, so a parse's announcements, state
// reports and command-start resets reach it, in stream order (docs/specs/dor-tool.md).
it('forwards a parse\'s Tool events in stream order only to the PTY owner', async () => {
  const owner = fakeWebview();
  const other = fakeWebview();
  const first = router.attachRouter(owner.channel, {});
  const second = router.attachRouter(other.channel, {});
  try {
    owner.send({ type: 'dormouse:init' });
    other.send({ type: 'dormouse:init' });
    owner.send({ type: 'pty:spawn', id: 'tool-epoch', options: { cwd: '/repo' } });
    const key = await liveKey(owner, 'tool-epoch');
    ptys.callbacks!.onToolMessage('tool-epoch', body(stateSequence({ dirty: true }, key)));
    ptys.callbacks!.onData('tool-epoch', '\x1b]633;D;0\x07\x1b]633;C\x07');
    expect(owner.posted.filter(message => message.type === 'terminal:toolEvents').map(message => message.events)).toEqual([
      [{ kind: 'toolRunStart' }],
      [{ kind: 'toolState', state: { dirty: true } }],
      [{ kind: 'toolRunStart' }],
    ]);
    expect(other.posted.filter(message => message.type === 'terminal:toolEvents')).toEqual([]);
  } finally {
    first.dispose();
    second.dispose();
  }
});

// An OSC 367 `open` reaches the renderer only under the key of the run the
// owning webview launched there (docs/specs/dor-tool.md -> OSC 367).
it('acts on an OSC 367 open only under its Session\'s live run key', async () => {
  const owner = fakeWebview();
  const other = fakeWebview();
  const attached = router.attachRouter(owner.channel, {});
  const watching = router.attachRouter(other.channel, {});
  const open = (path: string, key: string) => ptys.callbacks!.onToolMessage('tool-open', body(openSequence({ path }, key)));
  try {
    owner.send({ type: 'dormouse:init' });
    other.send({ type: 'dormouse:init' });
    owner.send({ type: 'pty:spawn', id: 'tool-open', options: { cwd: '/repo' } });
    // Only the PTY's owner mints a launch for it.
    other.send({ type: 'tool:control', request: { op: 'launch', id: 'tool-open' }, requestId: 'not-owner' });
    expect(await answered(other, 'not-owner')).not.toMatchObject({ status: 'launch' });
    const key = await liveKey(owner, 'tool-open');
    open('/forged', 'A'.repeat(22));
    open('/keyed', key);
    ptys.callbacks!.onData('tool-open', '\x1b]633;D;0\x07');
    open('/retired', key);
    expect(owner.posted.flatMap(message => message.type === 'terminal:toolEvents' ? message.events : [])
      .flatMap(event => event.kind === 'toolOpen' ? [event.open.path] : [])).toEqual(['/keyed']);
  } finally {
    attached.dispose();
    watching.dispose();
  }
});

it('mints a launch only for a live PTY, takes its run\'s key out of the output, and opens no stream for a late message', async () => {
  const owner = fakeWebview();
  const attached = router.attachRouter(owner.channel, {});
  try {
    owner.send({ type: 'dormouse:init' });
    owner.send({ type: 'pty:spawn', id: 'tool-redact', options: { cwd: '/repo' } });
    const key = await liveKey(owner, 'tool-redact');
    expect(ptys.redact!('tool-redact', `cut short;${key}\x07 more`)).toBe('cut short;\x07 more');
    ptys.callbacks!.onExit('tool-redact', 0);
    ptys.buffered.set('tool-redact', { alive: false });
    owner.send({ type: 'tool:control', request: { op: 'launch', id: 'tool-redact' }, requestId: 'exited' });
    expect(await answered(owner, 'exited')).toMatchObject({ status: 'error' });
    ptys.callbacks!.onToolMessage('tool-redact', body(stateSequence({ dirty: true }, key)));
    expect(ptys.redact!('tool-redact', key)).toBe(key);
  } finally {
    attached.dispose();
  }
});

// The webview's confirmation is consent, not validation: the extension host
// refuses what `normalizeExternalUri` refuses (docs/specs/security-local.md).
it('revalidates an external open in the extension host, refusing the schemes the dialog refuses', () => {
  const webview = fakeWebview();
  const attached = router.attachRouter(webview.channel, {});
  opened.length = 0;
  try {
    for (const uri of ['ms-msdt:x', 'search-ms:query=x', 'javascript:alert(1)', 'vscode://file/x.ts', 'https://example.com/']) {
      webview.send({ type: 'dormouse:openExternal', uri });
    }
    expect(opened).toEqual(['vscode://file/x.ts', 'https://example.com/']);
  } finally {
    attached.dispose();
  }
});

it('writes the clipboard through VS Code, answering by request id with any error', async () => {
  const webview = fakeWebview();
  const attached = router.attachRouter(webview.channel, {});
  vsClipboard.written.length = 0;
  try {
    webview.send({ type: 'clipboard:writeText', text: 'copied', requestId: 'req-3' });
    await vi.waitFor(() => expect(webview.posted).toContainEqual({ type: 'clipboard:written', requestId: 'req-3' }));
    expect(vsClipboard.written).toEqual(['copied']);
    vsClipboard.fail = true;
    webview.send({ type: 'clipboard:writeText', text: 'lost', requestId: 'req-4' });
    await vi.waitFor(() => expect(webview.posted).toContainEqual({ type: 'clipboard:written', error: 'clipboard unavailable', requestId: 'req-4' }));
  } finally {
    vsClipboard.fail = false;
    attached.dispose();
  }
});

/** Activation's counter, in a throwaway `globalStorageUri`. */
async function activateSurfaceIds(): Promise<void> {
  const storage = await tempStorageDir();
  onTestFinished(() => removeDir(storage));
  (await import('../src/surface-ids')).initSurfaceIds(storage);
}

it('answers a Surface id reservation from the install counter, by request id', async () => {
  await activateSurfaceIds();
  const webview = fakeWebview();
  const disposable = router.attachRouter(webview.channel, {});
  try {
    webview.send({ type: 'surface:reserveIds', count: 2, floor: 41, requestId: 'req-7' });
    await vi.waitFor(() => expect(webview.posted).toContainEqual({ type: 'surface:reservedIds', ids: ['surface:42', 'surface:43'], requestId: 'req-7' }));
  } finally { disposable.dispose(); }
});

it('reserves above every Surface PTY this extension host holds, whatever floor the asking panel restored', async () => {
  await activateSurfaceIds();
  const sibling = fakeWebview();
  const asking = fakeWebview();
  const disposables = [router.attachRouter(sibling.channel, {}), router.attachRouter(asking.channel, {})];
  try {
    sibling.send({ type: 'pty:spawn', id: 'surface:90', options: { cwd: '/repo' } });
    sibling.send({ type: 'pty:spawn', id: 'surface-uuid', options: { cwd: '/repo' } });
    asking.send({ type: 'surface:reserveIds', count: 1, floor: 5, requestId: 'req-8' });
    await vi.waitFor(() => expect(asking.posted).toContainEqual({ type: 'surface:reservedIds', ids: ['surface:91'], requestId: 'req-8' }));
  } finally { for (const disposable of disposables) disposable.dispose(); }
});

// The colour cache answers OSC 10/11/12 from the last whole theme push, exactly
// as the sidecar's `setThemeColors` does (lib/src/host/remote/sidecar-entry.ts).
it('drops a malformed theme push whole, keeping the last good one', () => {
  const webview = fakeWebview();
  const disposable = router.attachRouter(webview.channel, {});
  const written: string[] = [];
  ptys.onWrite = (_id, data) => void written.push(data);
  try {
    webview.send({ type: 'dormouse:init' });
    webview.send({ type: 'dormouse:themeColors', foreground: '#ffffff', background: '#102030', cursor: '#abcdef' });
    webview.send({ type: 'dormouse:themeColors', foreground: '#000000' } as never);
    webview.send({ type: 'dormouse:themeColors', foreground: '#000000', background: 7, cursor: '#000000' } as never);
    webview.send({ type: 'pty:spawn', id: 'pty-theme', options: { cwd: '/repo' } });
    ptys.callbacks!.onData('pty-theme', '\x1b]10;?\x07\x1b]11;?\x07');
    expect(written).toEqual([
      '\x1b]10;rgb:ffff/ffff/ffff\x1b\\',
      '\x1b]11;rgb:1010/2020/3030\x1b\\',
    ]);
  } finally { disposable.dispose(); }
});

// docs/specs/transport.md -> "Output flow control".
describe('output flow control', () => {
  it('counts what it posts the owning webview as `pty:data`, and takes only that webview’s acknowledgement', () => {
    const owner = fakeWebview();
    const other = fakeWebview();
    const disposables = [router.attachRouter(owner.channel, {}), router.attachRouter(other.channel, {})];
    try {
      owner.send({ type: 'dormouse:init' });
      other.send({ type: 'dormouse:init' });
      owner.send({ type: 'pty:spawn', id: 'pty-flow', options: { cwd: '/repo' } });
      ptys.flow = [];
      // The webview's share is the parse's: an OSC it stripped is never owed.
      ptys.callbacks!.onData('pty-flow', 'hello\x1b]633;A\x07');
      other.send({ type: 'pty:ack', id: 'pty-flow', chars: 5 });
      owner.send({ type: 'pty:ack', id: 'pty-flow', chars: 5 });
      expect(ptys.flow).toEqual(['sent pty-flow 5', 'ack pty-flow 5']);
    } finally { for (const disposable of disposables) disposable.dispose(); }
  });

  it('forgives a webview’s PTYs when it re-initializes, and those a view leaves running; a closing panel kills instead', () => {
    const view = fakeWebview();
    const panel = fakeWebview();
    const viewRouter = router.attachRouter(view.channel, {});
    const panelRouter = router.attachRouter(panel.channel, { killOnDispose: true });
    view.send({ type: 'dormouse:init' });
    panel.send({ type: 'dormouse:init' });
    view.send({ type: 'pty:spawn', id: 'pty-view', options: { cwd: '/repo' } });
    panel.send({ type: 'pty:spawn', id: 'pty-panel', options: { cwd: '/repo' } });
    ptys.flow = [];
    view.send({ type: 'dormouse:init' });
    viewRouter.dispose();
    panelRouter.dispose();
    expect(ptys.flow).toEqual(['reset pty-view', 'reset pty-view']);
    expect(ptys.order).toContain('kill pty-panel');
  });
});

describe('session flush', () => {
  it('waits for ordered host writes after the webview acknowledges its flush', async () => {
    vi.useFakeTimers();
    const webview = fakeWebview();
    const finish: (() => void)[] = [];
    const save = vi.fn(() => new Promise<void>((resolve) => finish.push(resolve)));
    const disposable = router.attachRouter(webview.channel, { onSaveState: save });
    try {
      webview.send({ type: 'dormouse:init' });
      let flushed = false;
      const flushing = router.flushAllSessions().then(() => { flushed = true; });
      const request = webview.posted.find((message) => message.type === 'dormouse:flushSessionSave')!;
      webview.send({ type: 'dormouse:saveState', state: { revision: 1 } });
      webview.send({ type: 'dormouse:saveState', state: { revision: 2 } });
      webview.send({ type: 'dormouse:flushSessionSaveDone', requestId: request.requestId });
      await vi.advanceTimersByTimeAsync(0);
      expect(save.mock.calls).toEqual([[{ revision: 1 }]]);
      expect(flushed).toBe(false);

      finish[0]();
      await vi.advanceTimersByTimeAsync(0);
      expect(save.mock.calls).toEqual([[{ revision: 1 }], [{ revision: 2 }]]);
      expect(flushed).toBe(false);

      finish[1]();
      await flushing;
      expect(flushed).toBe(true);
    } finally {
      disposable.dispose();
      vi.useRealTimers();
    }
  });

  it('continues saving after a rejected host write', async () => {
    const webview = fakeWebview();
    const save = vi.fn().mockRejectedValueOnce(new Error('write failed')).mockResolvedValue(undefined);
    const disposable = router.attachRouter(webview.channel, { onSaveState: save });
    try {
      webview.send({ type: 'dormouse:init' });
      const flushing = router.flushAllSessions();
      const request = webview.posted.find((message) => message.type === 'dormouse:flushSessionSave')!;
      webview.send({ type: 'dormouse:saveState', state: { revision: 1 } });
      webview.send({ type: 'dormouse:saveState', state: { revision: 2 } });
      webview.send({ type: 'dormouse:flushSessionSaveDone', requestId: request.requestId });
      await flushing;
      expect(save).toHaveBeenCalledTimes(2);
    } finally {
      disposable.dispose();
    }
  });

  it('keeps the shutdown deadline when an acknowledged host write stalls', async () => {
    vi.useFakeTimers();
    const webview = fakeWebview();
    const disposable = router.attachRouter(webview.channel, {
      onSaveState: () => new Promise<void>(() => {}),
    });
    try {
      webview.send({ type: 'dormouse:init' });
      const flushing = router.flushAllSessions(25);
      const request = webview.posted.find((message) => message.type === 'dormouse:flushSessionSave')!;
      webview.send({ type: 'dormouse:saveState', state: {} });
      webview.send({ type: 'dormouse:flushSessionSaveDone', requestId: request.requestId });
      await vi.advanceTimersByTimeAsync(25);
      await flushing;
    } finally {
      disposable.dispose();
      vi.useRealTimers();
    }
  });
});

describe('webview fan-out', () => {
  it('counts one answer per webview, however many times it answers', async () => {
    // A duplicate post, or a webview answering after the budget already
    // settled the request under an id that later repeated, would otherwise
    // contribute its panes to the directory twice over.
    const first = fakeWebview();
    const second = fakeWebview();
    const disposeFirst = router.attachRouter(first.channel);
    const disposeSecond = router.attachRouter(second.channel);
    try {
      const collecting = wiring.peer!.brokerRequest('directory', {});
      const requestId = first.lastAskId();

      first.send({ type: 'peer:answer', requestId, results: [{ surfaceId: 'a' }] } as never);
      first.send({ type: 'peer:answer', requestId, results: [{ surfaceId: 'a' }] } as never);
      second.send({ type: 'peer:answer', requestId, results: [{ surfaceId: 'b' }] } as never);

      expect(await collecting).toEqual([{ surfaceId: 'a' }, { surfaceId: 'b' }]);
    } finally {
      disposeFirst.dispose();
      disposeSecond.dispose();
    }
  });

  it('says silent when a webview never answered, and not when each did', async () => {
    vi.useFakeTimers();
    const first = fakeWebview();
    const second = fakeWebview();
    const disposeFirst = router.attachRouter(first.channel);
    const disposeSecond = router.attachRouter(second.channel);
    try {
      const whole = wiring.peer!.brokerRequest('directory', {});
      first.send({ type: 'peer:answer', requestId: first.lastAskId(), results: [] } as never);
      second.send({ type: 'peer:answer', requestId: second.lastAskId(), results: [] } as never);
      expect((await whole).silent).toBeUndefined();

      const partial = wiring.peer!.brokerRequest('directory', {});
      first.send({ type: 'peer:answer', requestId: first.lastAskId(), results: [{ surfaceId: 'a' }] } as never);
      await vi.advanceTimersByTimeAsync(ASK_BUDGET_MS);
      const answers = await partial;
      expect(answers.silent).toBe(true);
      expect([...answers]).toEqual([{ surfaceId: 'a' }]);
    } finally {
      disposeFirst.dispose();
      disposeSecond.dispose();
      vi.useRealTimers();
    }
  });

  it('marks the directory stale when an answer arrives after its request settled', async () => {
    // The budget expired and the Burrow already rendered a snapshot without this
    // webview's panes. Nothing re-opens a settled request, so the repair has to
    // be the next collect — and an idle machine has no other reason to run one.
    const webview = fakeWebview();
    const disposable = router.attachRouter(webview.channel);
    try {
      const collecting = wiring.peer!.brokerRequest('directory', {});
      const requestId = webview.lastAskId();
      webview.send({ type: 'peer:answer', requestId, results: [] } as never);
      expect(await collecting).toEqual([]);

      const before = wiring.invalidations;
      webview.send({ type: 'peer:answer', requestId, results: [{ surfaceId: 'late' }] } as never);
      expect(wiring.invalidations).toBe(before + 1);
    } finally {
      disposable.dispose();
    }
  });
});

/**
 * `dor await` parks in the shared alert host, which lives here rather than in
 * the webview (docs/specs/alert.md → Await); its own suite covers the
 * bookkeeping. What this side owns is the wiring: the outcome reaches the
 * webview that asked, and nothing is left holding a completion claim when that
 * webview goes away.
 */
describe('await requests', () => {
  /** Every await outcome this webview was sent, in order. */
  function outcomes(webview: ReturnType<typeof fakeWebview>) {
    return webview.posted
      .filter((message) => message.type === 'alert:awaitResult')
      .map((message) => message as { awaitId: string; outcome: unknown });
  }

  it('judges a report after the command boundary written before it', async () => {
    const webview = fakeWebview();
    const disposable = router.attachRouter(webview.channel);
    try {
      ptys.callbacks!.onData('pty-ordered', '\x1b]633;E;./build.sh\x07\x1b]633;C\x07');
      alert(webview, { op: 'await', awaitId: 'await-ordered', id: 'pty-ordered', until: 'rest', timeoutMs: 600_000 });

      // A precmd hook reports after the shell's finish, in the same read.
      ptys.callbacks!.onData('pty-ordered', '\x1b]633;D;0\x07\x1b]777;notify;Command completed;./build.sh\x1b\\');
      await Promise.resolve();

      expect(outcomes(webview)).toEqual([
        { type: 'alert:awaitResult', awaitId: 'await-ordered', outcome: expect.objectContaining({ kind: 'resolved', cause: 'exit' }) },
      ]);
    } finally {
      disposable.dispose();
    }
  });

  it('cancels what is still parked when the webview goes away', async () => {
    const webview = fakeWebview();
    const disposable = router.attachRouter(webview.channel);
    alert(webview, { op: 'await', awaitId: 'await-2', id: 'pty-2', until: 'exit', timeoutMs: 600_000 });
    expect(router.getAlertStates().get('pty-2')?.awaited).toBe(true);

    // A webview that cannot deliver an outcome must not hold a claim open, so
    // the completion it was absorbing rings the human normally again.
    disposable.dispose();
    await Promise.resolve();

    expect(router.getAlertStates().get('pty-2')?.awaited).toBe(false);
  });

  it('still answers an await it cancels on the way out', async () => {
    const webview = fakeWebview();
    const disposable = router.attachRouter(webview.channel);
    alert(webview, { op: 'await', awaitId: 'await-3', id: 'pty-3', until: 'rest', timeoutMs: 600_000 });

    // `handle.cancel()`'s outcome lands a microtask later, after the router has
    // stopped posting — so dispose answers synchronously instead. Without that
    // the webview's promise never settles and the `dor` client blocks to its
    // own deadline (docs/specs/alert.md → Await).
    disposable.dispose();
    await Promise.resolve();

    expect(outcomes(webview)).toHaveLength(1);
    expect(outcomes(webview)[0]).toMatchObject({
      awaitId: 'await-3',
      outcome: { kind: 'cancelled' },
    });
  });
});

/**
 * Each webview is one engagement viewer of the shared alert manager
 * (docs/specs/alert.md → Engagement), so what one webview reports can never
 * disengage a Session another one is showing.
 */
describe('engagement viewers', () => {
  function status(id: string): string | undefined {
    return router.getAlertStates().get(id)?.status;
  }

  it('keeps one webview blurring from disengaging another', () => {
    const a = fakeWebview();
    const b = fakeWebview();
    const disposeA = router.attachRouter(a.channel);
    const disposeB = router.attachRouter(b.channel);
    try {
      alert(a, { op: 'engagement', state: { present: true, focusId: 'pty-a' } });
      alert(b, { op: 'engagement', state: { present: true, focusId: 'pty-b' } });
      alert(a, { op: 'engagement', state: { present: false, focusId: null }, lapse: 'leave' });

      ptys.callbacks!.onData('pty-b', REPORT);
      expect(status('pty-b')).not.toBe('ALERT_RINGING');
    } finally {
      disposeA.dispose();
      disposeB.dispose();
    }
  });

  it('acknowledges for the webview that sent it', () => {
    const webview = fakeWebview();
    const disposable = router.attachRouter(webview.channel);
    try {
      ptys.callbacks!.onData('pty-ack', REPORT);
      expect(status('pty-ack')).toBe('ALERT_RINGING');
      alert(webview, { op: 'acknowledge', id: 'pty-ack' });
      expect(router.getAlertStates().get('pty-ack')).toMatchObject({ status: 'IDLE', todo: true });
    } finally {
      disposable.dispose();
    }
  });

  it('acknowledges user input, echo window included, before writing it', () => {
    const webview = fakeWebview();
    const disposable = router.attachRouter(webview.channel);
    try {
      ptys.callbacks!.onData('pty-typed', REPORT);
      const atWrite: Array<string | undefined> = [];
      ptys.onWrite = (id) => void atWrite.push(status(id));
      webview.send({ type: 'pty:input', id: 'pty-typed', data: '\x1b[I' });
      webview.send({ type: 'pty:input', id: 'pty-typed', data: 'y', userInput: true });
      expect(atWrite).toEqual(['ALERT_RINGING', 'IDLE']);
      expect(router.getAlertStates().get('pty-typed')?.todo).toBe(false);
    } finally {
      disposable.dispose();
    }
  });

  // A remote Client's keystrokes reach the PTY through this window's own
  // Burrow or over the peer link from the broker's, never through a webview:
  // the host acknowledges them itself (docs/specs/alert.md → Engagement).
  it.each(['burrow', 'peer'] as const)('acknowledges a Client\'s input before writing it (%s)', (path) => {
    const deps = path === 'burrow' ? wiring.burrow! : wiring.peer!;
    ptys.callbacks!.onData('pty-remote', REPORT);
    const atWrite: Array<string | undefined> = [];
    ptys.onWrite = (id) => void atWrite.push(status(id));
    // A phone's tap in tmux reaches the PTY, acknowledging nothing, as the desktop's does.
    deps.writePty('pty-remote', '\x1b[<0;10;5M');
    deps.writePty('pty-remote', 'y');
    expect(atWrite).toEqual(['ALERT_RINGING', 'IDLE']);
    expect(router.getAlertStates().get('pty-remote')?.todo).toBe(false);
  });

  it('answers a sync with its own Sessions named and the settings, to that webview alone', () => {
    const asking = fakeWebview();
    const other = fakeWebview();
    const first = router.attachRouter(asking.channel);
    const second = router.attachRouter(other.channel);
    try {
      alert(asking, { op: 'initializeSettings', settings: {} as never });
      asking.send({ type: 'pty:spawn', id: 'pty-mine', options: { cwd: '/repo' } });
      other.send({ type: 'pty:spawn', id: 'pty-theirs', options: { cwd: '/repo' } });
      asking.posted.length = 0;
      other.posted.length = 0;

      alert(asking, { op: 'sync', ids: ['pty-mine', 'pty-theirs'] });
      expect(asking.posted.map((message) => [message.type, (message as { id?: string }).id])).toEqual([
        ['alert:state', 'pty-mine'],
        ['alert:settings', undefined],
      ]);
      expect(other.posted).toEqual([]);
    } finally {
      first.dispose();
      second.dispose();
    }
  });

  it('stops engaging anything once its webview is disposed', () => {
    const webview = fakeWebview();
    const disposable = router.attachRouter(webview.channel);
    alert(webview, { op: 'engagement', state: { present: true, focusId: 'pty-gone' } });
    disposable.dispose();

    ptys.callbacks!.onData('pty-gone', REPORT);
    expect(status('pty-gone')).toBe('ALERT_RINGING');
  });

  it('treats recreated webview content as a new realm', async () => {
    const webview = fakeWebview();
    const disposable = router.attachRouter(webview.channel);
    try {
      webview.send({ type: 'dormouse:init' });
      alert(webview, { op: 'engagement', state: { present: true, focusId: 'pty-init' } });
      alert(webview, { op: 'await', awaitId: 'await-init', id: 'pty-init', until: 'exit', timeoutMs: 600_000 });

      // The content was destroyed and rebuilt; the old one's engagement and
      // parked awaits went with it.
      webview.send({ type: 'dormouse:init' });
      await Promise.resolve();
      expect(webview.posted).toContainEqual(expect.objectContaining({
        type: 'alert:awaitResult', awaitId: 'await-init', outcome: expect.objectContaining({ kind: 'cancelled' }),
      }));
      ptys.callbacks!.onData('pty-init', REPORT);
      expect(status('pty-init')).toBe('ALERT_RINGING');
    } finally {
      disposable.dispose();
    }
  });
});

/**
 * The host decides when a ring is spoken or pushed (docs/specs/alert.md →
 * Alarm settings): speech to the connected webview showing the Session, a push
 * from here, held back while this VS Code window is in use.
 */
describe('alarm delivery', () => {
  const SESSIONS = { 'pty-1': { label: 'pnpm build', overrides: {} } };

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('speaks a due alarm only in the connected webview that shows the Session', () => {
    const other = fakeWebview();
    const owner = fakeWebview();
    const first = router.attachRouter(other.channel);
    const second = router.attachRouter(owner.channel);
    try {
      other.send({ type: 'dormouse:init' });
      owner.send({ type: 'dormouse:init' });
      alert(owner, { op: 'initializeSettings', settings: { speakEnabled: true, speakDelayMs: 1_000 } as never });
      owner.send({ type: 'pty:spawn', id: 'pty-1', options: { cwd: '/repo' } });
      ptys.callbacks!.onData('pty-1', REPORT);
      vi.advanceTimersByTime(1_000);
      const episodeId = router.getAlertStates().get('pty-1')!.episode!.id;
      expect(owner.posted.filter((message) => message.type === 'alert:speak'))
        .toEqual([{ type: 'alert:speak', id: 'pty-1', episodeId }]);
      expect(other.posted.filter((message) => message.type === 'alert:speak')).toEqual([]);
    } finally {
      first.dispose();
      second.dispose();
    }
  });

  it('pushes from the host, titled by the label its view published, after the view is gone', () => {
    const webview = fakeWebview();
    const disposable = router.attachRouter(webview.channel);
    alert(webview, { op: 'initializeSettings', settings: { pushEnabled: true, pushDelayMs: 1_000 } as never });
    webview.send({ type: 'pty:spawn', id: 'pty-1', options: { cwd: '/repo' } });
    alert(webview, { op: 'sessions', sessions: SESSIONS });
    // The view goes away; its PTYs live on.
    disposable.dispose();
    ptys.callbacks!.onData('pty-1', REPORT);
    vi.advanceTimersByTime(1_000);
    expect(wiring.pushes).toEqual([['pty-1', 'pnpm build']]);
  });

  it('holds a push back while this VS Code window is focused and active', () => {
    const moveWindow = (state: { focused: boolean; active: boolean }) =>
      router.reportWindowPresence(state as never);
    const webview = fakeWebview();
    const disposable = router.attachRouter(webview.channel);
    try {
      alert(webview, { op: 'initializeSettings', settings: { pushEnabled: true, pushDelayMs: 1_000 } as never });
      webview.send({ type: 'pty:spawn', id: 'pty-1', options: { cwd: '/repo' } });
      moveWindow({ focused: true, active: true });
      ptys.callbacks!.onData('pty-1', REPORT);
      vi.advanceTimersByTime(1_000);
      expect(wiring.pushes).toEqual([]);

      // Focus alone is not presence: VS Code lapses `active` without input.
      alert(webview, { op: 'dismiss', id: 'pty-1' });
      webview.send({ type: 'pty:input', id: 'pty-1', data: 'y\r' });
      ptys.callbacks!.onData('pty-1', 'output');
      moveWindow({ focused: true, active: false });
      ptys.callbacks!.onData('pty-1', REPORT);
      // One isolated chunk is not confirmed work, so nothing defers the ring.
      vi.advanceTimersByTime(999);
      expect(wiring.pushes).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(wiring.pushes).toEqual([['pty-1', 'terminal']]);
    } finally {
      disposable.dispose();
    }
  });
});

/**
 * A disposed WebviewView leaves its PTYs alive for the view's next router
 * (docs/specs/vscode.md); an editor panel re-initializing in between must not
 * take them into its Workspace.
 */
it('leaves a disposed view\'s PTYs for the view, not a re-initializing panel', () => {
  const view = fakeWebview();
  const viewRouter = router.attachRouter(view.channel, {});
  view.send({ type: 'dormouse:init' });
  view.send({ type: 'pty:spawn', id: 'view-pty', options: { cwd: '/repo' } });
  viewRouter.dispose();

  const panel = fakeWebview();
  const panelRouter = router.attachRouter(panel.channel, { killOnDispose: true });
  const reopened = fakeWebview();
  const reopenedRouter = router.attachRouter(reopened.channel, {});
  try {
    panel.send({ type: 'dormouse:init' });
    expect(panel.posted.filter((message) => message.type === 'pty:list').at(-1)).toMatchObject({ ptys: [] });
    reopened.send({ type: 'dormouse:init' });
    expect(reopened.posted.filter((message) => message.type === 'pty:list').at(-1))
      .toMatchObject({ ptys: [{ id: 'view-pty', alive: true }] });
  } finally {
    panelRouter.dispose();
    reopenedRouter.dispose();
  }
});

/**
 * VS Code reloads an editor tab's document under the same router when it moves
 * the tab to another window; the reloaded page resumes only if it is told its
 * PTYs are still here.
 */
describe('an editor panel re-initializing', () => {
  it('lists nothing to a brand-new panel, so it boots a fresh terminal', () => {
    // A disposed view's orphan is about, which the panel must not adopt.
    const view = fakeWebview();
    const viewRouter = router.attachRouter(view.channel, {});
    view.send({ type: 'dormouse:init' });
    view.send({ type: 'pty:spawn', id: 'view-pty', options: { cwd: '/repo' } });
    viewRouter.dispose();

    const panel = fakeWebview();
    const panelRouter = router.attachRouter(panel.channel, { killOnDispose: true });
    try {
      panel.send({ type: 'dormouse:init' });
      expect(panel.posted.filter((message) => message.type === 'pty:list')).toEqual([{ type: 'pty:list', ptys: [] }]);
      expect(panel.posted.filter((message) => message.type === 'pty:replay')).toEqual([]);
    } finally {
      panelRouter.dispose();
    }
  });

  it('replays a PTY whose shell signed its boundaries with that spawn\'s nonce, which no webview option names', () => {
    const panel = fakeWebview();
    const panelRouter = router.attachRouter(panel.channel, { killOnDispose: true });
    try {
      panel.send({ type: 'dormouse:init' });
      panel.send({ type: 'pty:spawn', id: 'signed-pty', options: { cwd: '/repo', shellNonce: 'from_the-webview-options' } as never });
      const nonce = ptys.spawned.get('signed-pty')?.shellNonce as string;
      expect(nonce).toMatch(/^[A-Za-z0-9_-]{32}$/);
      ptys.scrollback.set('signed-pty', 'history');
      ptys.callbacks!.onData('signed-pty', `\x1b]633;A;${nonce}\x07`);
      panel.posted.length = 0;

      panel.send({ type: 'dormouse:init' });
      expect(panel.posted.filter((message) => message.type === 'pty:replay'))
        .toEqual([{ type: 'pty:replay', id: 'signed-pty', data: 'history', shellNonce: nonce }]);
    } finally {
      panelRouter.dispose();
    }
  });

  it('replays an exited PTY whose shell had signed with its nonce', () => {
    const panel = fakeWebview();
    const panelRouter = router.attachRouter(panel.channel, { killOnDispose: true });
    try {
      panel.send({ type: 'dormouse:init' });
      panel.send({ type: 'pty:spawn', id: 'exited-signed-pty', options: { cwd: '/repo' } });
      const nonce = ptys.spawned.get('exited-signed-pty')?.shellNonce as string;
      ptys.scrollback.set('exited-signed-pty', 'history');
      ptys.callbacks!.onData('exited-signed-pty', `\x1b]633;A;${nonce}\x07`);
      ptys.callbacks!.onExit('exited-signed-pty', 0);
      panel.posted.length = 0;

      panel.send({ type: 'dormouse:init' });
      expect(panel.posted.filter((message) => message.type === 'pty:replay'))
        .toEqual([{ type: 'pty:replay', id: 'exited-signed-pty', data: 'history', shellNonce: nonce }]);
    } finally {
      panelRouter.dispose();
    }
  });

  it('replays an exited PTY\'s last Tool reports, past a post-exit flush', async () => {
    const panel = fakeWebview();
    const panelRouter = router.attachRouter(panel.channel, { killOnDispose: true });
    try {
      panel.send({ type: 'dormouse:init' });
      panel.send({ type: 'pty:spawn', id: 'exited-tool-pty', options: { cwd: '/repo' } });
      const key = await liveKey(panel, 'exited-tool-pty');
      ptys.callbacks!.onToolMessage('exited-tool-pty', body(stateSequence({ dirty: true }, key)));
      ptys.callbacks!.onExit('exited-tool-pty', 0);
      ptys.callbacks!.onData('exited-tool-pty', 'late');
      panel.posted.length = 0;

      panel.send({ type: 'dormouse:init' });
      expect(panel.posted.filter((message) => message.type === 'pty:replay'))
        .toEqual([{ type: 'pty:replay', id: 'exited-tool-pty', data: '', toolReports: [{ kind: 'toolState', state: { dirty: true } }] }]);
    } finally {
      panelRouter.dispose();
    }
  });

  it('lists its own live PTYs to its reloaded document, with their history', () => {
    const panel = fakeWebview();
    const panelRouter = router.attachRouter(panel.channel, { killOnDispose: true });
    try {
      panel.send({ type: 'dormouse:init' });
      panel.send({ type: 'pty:spawn', id: 'panel-pty', options: { cwd: '/repo' } });
      ptys.scrollback.set('panel-pty', 'history');
      panel.posted.length = 0;

      panel.send({ type: 'dormouse:init' });
      expect(panel.posted.filter((message) => message.type === 'pty:list'))
        .toMatchObject([{ ptys: [{ id: 'panel-pty', alive: true }] }]);
      expect(panel.posted.filter((message) => message.type === 'pty:replay'))
        .toEqual([{ type: 'pty:replay', id: 'panel-pty', data: 'history' }]);
      expect(ptys.order).not.toContain('kill panel-pty');
    } finally {
      panelRouter.dispose();
    }
  });
});

it('tells the view and every editor panel a newly selected shell', () => {
  const view = fakeWebview();
  const panel = fakeWebview();
  const viewRouter = router.attachRouter(view.channel, {});
  const panelRouter = router.attachRouter(panel.channel, { killOnDispose: true });
  try {
    router.broadcastSelectedShell({ shell: '/bin/zsh', args: ['-l'] });
    for (const webview of [view, panel]) {
      expect(webview.posted).toContainEqual({ type: 'dormouse:selectedShell', shell: '/bin/zsh', args: ['-l'] });
    }
  } finally {
    viewRouter.dispose();
    panelRouter.dispose();
  }
});

// The shared collector finishes on one replay per listed PTY
// (collectLivePtys), so an empty buffer still gets one rather than leaving the
// reconnect to wait out its timeout.
it('replays every listed PTY at a reconnect, an empty buffer included', () => {
  const view = fakeWebview();
  const viewRouter = router.attachRouter(view.channel, {});
  view.send({ type: 'dormouse:init' });
  view.send({ type: 'pty:spawn', id: 'quiet-pty', options: { cwd: '/repo' } });
  viewRouter.dispose();

  const reopened = fakeWebview();
  const reopenedRouter = router.attachRouter(reopened.channel, {});
  try {
    reopened.send({ type: 'dormouse:init' });
    expect(reopened.posted.filter((message) => message.type === 'pty:replay'))
      .toEqual([{ type: 'pty:replay', id: 'quiet-pty', data: '' }]);
  } finally {
    reopenedRouter.dispose();
  }
});

it('replays the whole retained history to every router that adopts a PTY', () => {
  // The view dragged to another container and back, twice: each move disposes
  // the router and a new one adopts the PTY. An adoption that drained a buffer
  // left the second one only the output since the first.
  const first = fakeWebview();
  const firstRouter = router.attachRouter(first.channel, {});
  first.send({ type: 'dormouse:init' });
  first.send({ type: 'pty:spawn', id: 'moved-pty', options: { cwd: '/repo' } });
  ptys.scrollback.set('moved-pty', 'history');
  firstRouter.dispose();

  for (const _move of [1, 2]) {
    const view = fakeWebview();
    const viewRouter = router.attachRouter(view.channel, {});
    try {
      view.send({ type: 'dormouse:init' });
      expect(view.posted.filter((message) => message.type === 'pty:replay'))
        .toEqual([{ type: 'pty:replay', id: 'moved-pty', data: 'history' }]);
    } finally {
      viewRouter.dispose();
    }
  }
});

/**
 * A Session's alert state follows its PTY here, whoever asked
 * (docs/specs/alert.md): started over, and seeded, at the spawn; removed at
 * the kill.
 */
describe('alert state follows the PTY', () => {
  it('spawns a cold-restored pane with its persisted TODO, and tells its webview', () => {
    const webview = fakeWebview();
    const disposable = router.attachRouter(webview.channel);
    try {
      webview.send({ type: 'dormouse:init' });
      ptys.callbacks!.onData('restored', '\x1b]9;last run\x07');
      webview.send({
        type: 'pty:spawn',
        id: 'restored',
        options: { cwd: '/repo', alert: { status: 'ALERT_RINGING', todo: true, notification: null } },
      });
      // The reminder, never the ring: the previous generation's state is gone.
      expect(router.getAlertStates().get('restored')).toMatchObject({ status: 'IDLE', todo: true, notification: null });
      expect(webview.posted.filter((message) => message.type === 'alert:state').at(-1)).toMatchObject({ id: 'restored', todo: true });
    } finally {
      disposable.dispose();
    }
  });

  it('removes a killed Session\'s alert state', () => {
    const webview = fakeWebview();
    const disposable = router.attachRouter(webview.channel);
    try {
      webview.send({ type: 'pty:spawn', id: 'pty-killed', options: { cwd: '/repo' } });
      ptys.callbacks!.onData('pty-killed', '\x1b]9;needs input\x07');
      webview.send({ type: 'pty:kill', id: 'pty-killed' });
      expect(router.getAlertStates().has('pty-killed')).toBe(false);
      expect(ptys.order).toContain('kill pty-killed');
    } finally {
      disposable.dispose();
    }
  });
});

// An editor panel's disposal kills its PTYs, and the webview that would have
// sent `pty:kill` for them is already gone: the host removes their entries.
it('removes the alert state of the PTYs a closing panel kills', async () => {
  const webview = fakeWebview();
  const disposable = router.attachRouter(webview.channel, { killOnDispose: true });
  webview.send({ type: 'pty:spawn', id: 'panel-pty', options: { cwd: '/repo' } });
  ptys.callbacks!.onData('panel-pty', '\x1b]9;needs input\x07');
  expect(router.getAlertStates().has('panel-pty')).toBe(true);

  disposable.dispose();
  await vi.waitFor(() => expect(ptys.order).toContain('kill panel-pty'));
  expect(router.getAlertStates().has('panel-pty')).toBe(false);
});

// A retained hidden webview is not promised a hidden page, so the extension
// says (docs/specs/dor-browser.md → "Resource Policy").
it('tells the webview whether VS Code shows it, on init and on each change', () => {
  const webview = fakeWebview();
  let visible = true;
  const listeners = new Set<(event: unknown) => void>();
  const onDidChange = ((listener: (event: unknown) => void) => {
    listeners.add(listener);
    return { dispose: () => listeners.delete(listener) };
  }) as never;
  const disposable = router.attachRouter(webview.channel, { shown: { current: () => visible, onDidChange } });
  const shown = () => webview.posted.filter((message) => message.type === 'dormouse:shown');
  try {
    webview.send({ type: 'dormouse:init' });
    expect(shown()).toEqual([{ type: 'dormouse:shown', shown: true }]);
    visible = false;
    for (const listener of listeners) listener({});
    expect(shown().at(-1)).toEqual({ type: 'dormouse:shown', shown: false });
  } finally { disposable.dispose(); }
  expect(listeners.size).toBe(0);
});

// docs/specs/dor-browser.md → "Iframe Proxy Leases": a webview's leases are
// held under its router, which ends them when the webview goes or reloads.
it('holds a webview\'s iframe leases under its router, and ends them with it', () => {
  const webview = fakeWebview();
  const other = fakeWebview();
  const disposable = router.attachRouter(webview.channel);
  const otherDisposable = router.attachRouter(other.channel);
  try {
    webview.send({ type: 'iframe:createProxyUrl', url: 'http://localhost:5173/', embedderOrigins: [], lease: 'surface:1#a', requestId: 'r1' });
    other.send({ type: 'iframe:createProxyUrl', url: 'http://localhost:5173/', embedderOrigins: [], lease: 'surface:1#a', requestId: 'r2' });
    const [owner, otherOwner] = iframeProxy.create.mock.calls.map(([, , lease]) => (lease as { owner: string; id: string }).owner);
    expect(owner).not.toBe(otherOwner);
    webview.send({ type: 'iframe:releaseProxy', lease: 'surface:1#a' });
    expect(iframeProxy.release).toHaveBeenLastCalledWith(owner, 'surface:1#a');
    webview.send({ type: 'dormouse:init' });
    expect(iframeProxy.release).toHaveBeenLastCalledWith(owner);
    iframeProxy.release.mockClear();
    disposable.dispose();
    expect(iframeProxy.release).toHaveBeenCalledWith(owner);
    expect(iframeProxy.release).not.toHaveBeenCalledWith(otherOwner);
  } finally {
    disposable.dispose();
    otherDisposable.dispose();
  }
});

// docs/specs/dor-browser.md → "Iframe External Origins": the proxy reads the
// network policy's allowed networks itself, and nothing the webview sends widens them.
it('bounds an upstream off this machine by the policy, never by the request', async () => {
  const webview = fakeWebview();
  const disposable = router.attachRouter(webview.channel);
  try {
    iframeProxy.create.mockClear();
    // Fields the message type lacks, which a compromised webview can send anyway.
    const widening = {
      type: 'iframe:createProxyUrl' as const, url: 'http://docs.example/', embedderOrigins: [], requestId: 'r',
      allowExternal: true, allowedNetworks: ['0.0.0.0/0'],
    };
    webview.send(widening);
    const access = iframeProxy.create.mock.calls[0]![3] as { allowedNetworks: () => Promise<string[]> };
    expect(Object.keys(access)).toEqual(['allowedNetworks']);
    expect(await access.allowedNetworks()).toEqual(['100.64.0.0/10']);
  } finally {
    disposable.dispose();
  }
});

// The extension host asks the Tool, and only at a port that Session's process
// tree listens on.
it('asks a Tool to save at its announced path, only on a port its Session listens on', async () => {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"v":1,"dirty":false}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;
  ptys.ports['surface:1'] = [{ protocol: 'tcp', family: 'IPv4', address: '127.0.0.1', port, pid: 1 }];
  const webview = fakeWebview();
  const disposable = router.attachRouter(webview.channel);
  onTestFinished(() => disposable.dispose());
  const answer = (requestId: string) => vi.waitFor(() => {
    const saved = webview.posted.find((message) => message.type === 'tool:saved' && message.requestId === requestId);
    if (!saved) throw new Error('not answered yet');
    return (saved as { result: unknown }).result;
  });
  webview.send({ type: 'pty:spawn', id: 'surface:1', options: { cwd: '/repo' } });
  webview.send({ type: 'tool:save', request: { id: 'surface:1', port, path: '/tok/save' }, requestId: 'before' });
  expect(await answer('before')).toMatchObject({ saved: false });
  const key = await liveKey(webview, 'surface:1');
  ptys.callbacks!.onToolMessage('surface:1', body(serveSequence({ port, save: '/tok/save' }, key)));
  webview.send({ type: 'tool:save', request: { id: 'surface:1', port, path: '/tok/save' }, requestId: 'r1' });
  expect(await answer('r1')).toEqual({ saved: true });
  webview.send({ type: 'tool:save', request: { id: 'surface:2', port, path: '/tok/save' }, requestId: 'r2' });
  expect(await answer('r2')).toMatchObject({ saved: false });
  expect(seen).toEqual(['POST /tok/save']);
});
